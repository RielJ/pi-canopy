import "@xyflow/react/dist/style.css";
import "./graph.css";
import { useNavigate } from "@tanstack/react-router";
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Node,
} from "@xyflow/react";
import { NetworkIcon, SearchXIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { useGraphState, useGraphSubscription, type GraphSync } from "@/features/sync";
import {
  activeFilterCount,
  keptKey,
  keptThreadIds,
  matchesFilter,
  type ThreadFilter,
} from "./filter";
import { GraphContext, createGraphViewStore, type GraphContextValue } from "./graph-context";
import { lineageOf, nextInDirection, type Direction } from "./graph-nav";
import { CARD_HEIGHT, CARD_WIDTH, layoutGraph, type LayoutResult } from "./layout";
import { layoutEngine } from "./layout-engine";
import { GraphFilter } from "./graph-filter";
import { GraphToolbar } from "./graph-toolbar";
import { useRoots } from "./queries";
import { compactSearch, type GraphSearch } from "./search";
import { edgeTone, ThreadEdge, type ThreadFlowEdge } from "./thread-edge";
import { ThreadNode, type ThreadFlowNode } from "./thread-node";

const nodeTypes = { thread: ThreadNode };
const edgeTypes = { thread: ThreadEdge };
// React Flow 13 reads a numeric padding as pixels; a percentage scales with the viewport.
const FIT_VIEW_OPTIONS = { padding: "8%", maxZoom: 1 } as const;

export type GraphViewProps = {
  /** One root's graph; omit for every root side by side. */
  rootId?: string;
  /** The route's search params: thread filter, view and focus (W8). */
  search?: GraphSearch;
  /** Right-click (or the context-menu key) on a card. Thread actions menu, filled in by M2. */
  onThreadActions?: (threadId: string) => void;
};

/** The graph page (spec §6.7, W8): the toolbar over one root's graph, or all roots. */
export function GraphView({ rootId, search = {}, onThreadActions }: GraphViewProps) {
  const navigate = useNavigate();
  const graph = useGraphSubscription(rootId);
  const roots = useRoots();
  const headTitle = useGraphState(graph, (s) =>
    rootId === undefined ? undefined : s.nodes.get(rootId)?.title,
  );

  /** Another root keeps the filter and the view; focus belongs to one root's thread. */
  const showRoot = (target: string | undefined) => {
    const { focus: _focus, ...kept } = search;
    void (target === undefined
      ? navigate({ to: "/", search: kept })
      : navigate({ to: "/r/$rootId", params: { rootId: target }, search: kept }));
  };

  const { view: _view, focus: _focus, ...filter } = search;
  /** Filter changes replace the history entry: a reload keeps them, Back skips each keystroke. */
  const setFilter = (next: ThreadFilter) => {
    const search = compactSearch({ ...next, view: _view, focus: _focus });
    void (rootId === undefined
      ? navigate({ to: "/", search, replace: true })
      : navigate({ to: "/r/$rootId", params: { rootId }, search, replace: true }));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 py-3 pr-[max(0.75rem,env(safe-area-inset-right))] pl-[max(0.75rem,env(safe-area-inset-left))]">
      <GraphToolbar
        rootId={rootId}
        roots={roots.data}
        currentRootTitle={headTitle}
        onSelectRoot={showRoot}
        onRootCreated={(id) => void navigate({ to: "/r/$rootId", params: { rootId: id } })}
      >
        <GraphFilter filter={filter} onChange={setFilter} />
      </GraphToolbar>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background">
        <GraphCanvas
          // A new root gets a fresh canvas, so it fits the view again.
          key={graph.key}
          graph={graph}
          filter={filter}
          onClearFilter={() => setFilter({})}
          onOpenThread={(node) =>
            void navigate({
              to: "/r/$rootId/t/$threadId",
              params: { rootId: node.rootId, threadId: node.id },
            })
          }
          onThreadActions={onThreadActions}
        />
      </div>
    </div>
  );
}

const NO_FILTER: ThreadFilter = {};

type Layout = LayoutResult & { readonly edges: ThreadFlowEdge[] };

/** The canvas for one graph subscription, without routing; tests render this. */
export function GraphCanvas({
  graph,
  filter = NO_FILTER,
  onClearFilter,
  onOpenThread,
  onThreadActions,
}: {
  graph: GraphSync;
  /** Dims the cards that don't match; "Hide settled" also removes settled threads (W8). */
  filter?: ThreadFilter;
  onClearFilter?: () => void;
  onOpenThread(node: { id: string; rootId: string }): void;
  onThreadActions?: (threadId: string) => void;
}) {
  const loaded = useGraphState(graph, (s) => s.loaded);
  const error = useGraphState(graph, (s) => s.error);
  const topology = useGraphState(graph, (s) => s.topology);
  const hideSettled = filter.hideSettled === true;
  // "Hide settled" is the one filter that changes topology: a thread settling under it is a
  // layout change, so the kept set (as a string) is a layout input. Off, this is always "".
  const kept = useGraphState(graph, (s) => keptKey(keptThreadIds(s.nodes, { hideSettled })));
  const anyMatch = useGraphState(graph, (s) => {
    if (activeFilterCount(filter) === 0) return true;
    for (const node of s.nodes.values()) if (matchesFilter(node, filter)) return true;
    return s.nodes.size === 0;
  });
  const [layout, setLayout] = useState<Layout | null>(null);

  // Layout runs on topology changes only (spec §6.7): a status change never moves a card, and
  // the dimming filters never rerun it.
  useEffect(() => {
    if (!loaded) return;
    let current = true;
    const state = graph.store.getState();
    const keep = keptThreadIds(state.nodes, { hideSettled });
    const nodes = [...state.nodes.values()].filter((node) => keep?.has(node.id) ?? true);
    const edges = [...state.edges.values()].filter(
      (edge) => (keep?.has(edge.source) ?? true) && (keep?.has(edge.target) ?? true),
    );
    const flowEdges = edges.map((edge): ThreadFlowEdge => ({
      id: edge.id,
      type: "thread",
      source: edge.source,
      target: edge.target,
      data: { kind: edge.kind },
      focusable: false,
      selectable: false,
      // Decoration only: the cards carry the structure for assistive tech.
      ariaRole: "presentation",
      domAttributes: { "aria-hidden": true },
    }));
    void layoutGraph({ elk: layoutEngine(), nodes, edges }).then((result) => {
      if (current) setLayout({ ...result, edges: flowEdges });
    });
    return () => {
      current = false;
    };
    // `kept` is read through `keep`; it is here so a change to the kept set reruns the layout.
  }, [graph, loaded, topology, hideSettled, kept]);

  if (error !== undefined) {
    return (
      <Alert variant="destructive" className="m-4 w-auto self-start">
        <AlertTitle>Couldn't load the graph</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }
  if (!loaded || layout === null) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        Laying out the graph…
      </div>
    );
  }
  if (!anyMatch) {
    return (
      <Empty className="min-h-0 flex-1">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SearchXIcon />
          </EmptyMedia>
          <EmptyTitle>No threads match</EmptyTitle>
          <EmptyDescription>Change the filter or clear it to see every thread.</EmptyDescription>
        </EmptyHeader>
        {onClearFilter === undefined ? null : (
          <Button type="button" variant="outline" onClick={onClearFilter}>
            Clear filter
          </Button>
        )}
      </Empty>
    );
  }
  if (layout.positions.size === 0) {
    return (
      <Empty className="min-h-0 flex-1">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <NetworkIcon />
          </EmptyMedia>
          <EmptyTitle>No threads yet</EmptyTitle>
          <EmptyDescription>Threads you fork appear here as a graph.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <ReactFlowProvider>
      <Canvas
        graph={graph}
        layout={layout}
        filter={filter}
        onOpenThread={onOpenThread}
        onThreadActions={onThreadActions}
      />
    </ReactFlowProvider>
  );
}

function Canvas({
  graph,
  layout,
  filter,
  onOpenThread,
  onThreadActions,
}: {
  graph: GraphSync;
  layout: Layout;
  filter: ThreadFilter;
  onOpenThread(node: { id: string; rootId: string }): void;
  onThreadActions?: (threadId: string) => void;
}) {
  const flow = useReactFlow<ThreadFlowNode, ThreadFlowEdge>();
  const [view] = useState(() => {
    const store = createGraphViewStore();
    store.setState({ filter });
    return store;
  });
  // The route hands over a fresh object each render; only a different filter re-renders the cards.
  useEffect(() => {
    if (JSON.stringify(view.getState().filter) !== JSON.stringify(filter)) {
      view.setState({ filter });
    }
  }, [filter, view]);
  // Latest props for the stable context callbacks below.
  const latest = useRef({ layout, onOpenThread, onThreadActions, flow });
  useEffect(() => {
    latest.current = { layout, onOpenThread, onThreadActions, flow };
  });

  const nodes = useMemo(
    () =>
      [...layout.positions].map(([id, position]): ThreadFlowNode => ({
        id,
        type: "thread",
        position,
        data: {},
        width: CARD_WIDTH,
        height: CARD_HEIGHT,
        draggable: false,
        connectable: false,
        selectable: false,
      })),
    [layout],
  );
  const edges = useMemo(
    () =>
      layout.edges.filter((e) => layout.positions.has(e.source) && layout.positions.has(e.target)),
    [layout],
  );

  // The roving tab stop starts on the first card and moves off a card that is gone.
  useEffect(() => {
    const { activeId } = view.getState();
    if (activeId !== null && layout.positions.has(activeId)) return;
    view.setState({ activeId: layout.positions.keys().next().value ?? null });
  }, [layout, view]);

  const context = useMemo(
    (): GraphContextValue => ({
      graph,
      view,
      highlight(threadId) {
        const edges = graph.store.getState().edges.values();
        view.setState({ lineage: threadId === null ? null : lineageOf(threadId, edges) });
      },
      open(threadId) {
        const node = graph.store.getState().nodes.get(threadId);
        if (node !== undefined) latest.current.onOpenThread(node);
      },
      actions(threadId) {
        latest.current.onThreadActions?.(threadId);
      },
      move(threadId: string, direction: Direction) {
        const { layout: current, flow: instance } = latest.current;
        const target = nextInDirection({ from: threadId, direction, positions: current.positions });
        const point = target === undefined ? undefined : current.positions.get(target);
        if (target === undefined || point === undefined) return;
        view.setState({ activeId: target, focusPending: true });
        void instance.setCenter(point.x + CARD_WIDTH / 2, point.y + CARD_HEIGHT / 2, {
          zoom: instance.getZoom(),
          duration: reducedMotion() ? 0 : 200,
        });
      },
    }),
    [graph, view],
  );

  return (
    <GraphContext value={context}>
      {/* The shell gives `main` only a min-height, so React Flow's `height: 100%` needs a box
          with a definite height: an absolute one inside a flex-1 relative one. */}
      <div className="relative min-h-0 flex-1">
        <div className="thread-graph absolute inset-0" data-layout-ms={Math.round(layout.ms)}>
          <ReactFlow<ThreadFlowNode, ThreadFlowEdge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            forceColorMode="dark"
            fitView
            fitViewOptions={FIT_VIEW_OPTIONS}
            minZoom={0.1}
            maxZoom={1.5}
            onlyRenderVisibleElements
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable={false}
            edgesFocusable={false}
            elementsSelectable={false}
            deleteKeyCode={null}
            onPaneClick={() => view.setState({ lineage: null })}
            aria-label="Thread graph"
          >
            <Background gap={24} size={1} />
            <Controls showInteractive={false} />
            <MiniMap<ThreadFlowNode>
              pannable
              zoomable
              nodeColor={(node: Node) => minimapColor(graph, node.id)}
              nodeStrokeWidth={0}
              ariaLabel="Graph overview"
            />
          </ReactFlow>
        </div>
      </div>
    </GraphContext>
  );
}

function minimapColor(graph: GraphSync, id: string): string {
  const tone = edgeTone(graph.store.getState().nodes.get(id)?.status);
  return tone === "neutral" ? "var(--muted-foreground)" : `var(--status-${tone})`;
}

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
