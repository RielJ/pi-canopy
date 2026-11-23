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
import { NetworkIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { useGraphState, useGraphSubscription, type GraphSync } from "@/features/sync";
import { GraphContext, createGraphViewStore, type GraphContextValue } from "./graph-context";
import { lineageOf, nextInDirection, type Direction } from "./graph-nav";
import { CARD_HEIGHT, CARD_WIDTH, layoutGraph, type LayoutResult } from "./layout";
import { layoutEngine } from "./layout-engine";
import { GraphToolbar } from "./graph-toolbar";
import { useRoots } from "./queries";
import type { GraphSearch } from "./search";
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

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 py-3 pr-[max(0.75rem,env(safe-area-inset-right))] pl-[max(0.75rem,env(safe-area-inset-left))]">
      <GraphToolbar
        rootId={rootId}
        roots={roots.data}
        currentRootTitle={headTitle}
        onSelectRoot={showRoot}
        onRootCreated={(id) => void navigate({ to: "/r/$rootId", params: { rootId: id } })}
      />
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background">
        <GraphCanvas
          // A new root gets a fresh canvas, so it fits the view again.
          key={graph.key}
          graph={graph}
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

type Layout = LayoutResult & { readonly edges: ThreadFlowEdge[] };

/** The canvas for one graph subscription, without routing; tests render this. */
export function GraphCanvas({
  graph,
  onOpenThread,
  onThreadActions,
}: {
  graph: GraphSync;
  onOpenThread(node: { id: string; rootId: string }): void;
  onThreadActions?: (threadId: string) => void;
}) {
  const loaded = useGraphState(graph, (s) => s.loaded);
  const error = useGraphState(graph, (s) => s.error);
  const topology = useGraphState(graph, (s) => s.topology);
  const [layout, setLayout] = useState<Layout | null>(null);

  // Layout runs on topology changes only (spec §6.7): a status change never moves a card.
  useEffect(() => {
    if (!loaded) return;
    let current = true;
    const { nodes, edges } = graph.store.getState();
    const flowEdges = [...edges.values()].map((edge): ThreadFlowEdge => ({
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
    void layoutGraph({ elk: layoutEngine(), nodes: nodes.values(), edges: edges.values() }).then(
      (result) => {
        if (current) setLayout({ ...result, edges: flowEdges });
      },
    );
    return () => {
      current = false;
    };
  }, [graph, loaded, topology]);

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
        onOpenThread={onOpenThread}
        onThreadActions={onThreadActions}
      />
    </ReactFlowProvider>
  );
}

function Canvas({
  graph,
  layout,
  onOpenThread,
  onThreadActions,
}: {
  graph: GraphSync;
  layout: Layout;
  onOpenThread(node: { id: string; rootId: string }): void;
  onThreadActions?: (threadId: string) => void;
}) {
  const flow = useReactFlow<ThreadFlowNode, ThreadFlowEdge>();
  const [view] = useState(createGraphViewStore);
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
