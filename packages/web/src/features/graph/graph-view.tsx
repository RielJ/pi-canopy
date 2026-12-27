import "@xyflow/react/dist/style.css";
import "./graph.css";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  Background,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useReactFlowStoreApi,
  type Node,
} from "@xyflow/react";
import { XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { GraphSync } from "@/features/sync/graph-store";
import { useGraphState, useGraphSubscription } from "@/features/sync/sync-provider";
import {
  activeFilterCount,
  keptKey,
  keptThreadIds,
  matchesFilter,
  type ThreadFilter,
} from "./filter/filter";
import { GraphContext, createGraphViewStore, type GraphContextValue } from "./canvas/graph-context";
import {
  focusViewport,
  initialViewport,
  lineageOf,
  nextInDirection,
  type Direction,
} from "./canvas/graph-nav";
import { CARD_HEIGHT, CARD_WIDTH, layoutGraph, type LayoutResult } from "./layout/layout";
import { layoutEngine } from "./layout/layout-engine";
import { NoThreadsMatch, NoThreadsYet, RootNotFound } from "./graph-empty";
import { tagOptions } from "./filter/filter";
import { GraphFilter } from "./filter/graph-filter";
import { GraphViewToggle } from "./toolbar/graph-view-toggle";
import { HeaderSlot } from "@/lib/header-slot";
import { GraphToolbar } from "./toolbar/graph-toolbar";
import { useFreshRoots } from "@/features/threads/fresh-roots";
import { useRoots } from "@/features/threads/queries";
import { useKeptValue } from "@/lib/use-kept-value";
import {
  NONE_STARTED,
  startedBy,
  startedEdges,
  type StartedBy,
} from "@/features/threads/started-by";
import { hiddenRootIds, pickerRoots } from "./toolbar/put-away-roots";
import { useActiveProject } from "@/features/projects/active-project";
import { CardTasksContext, useCardTasks } from "./canvas/card-task";
import { waitingOnIds } from "./canvas/card-facts";
import { TreeRootsContext } from "./canvas/node-menu";
import { compactSearch, type GraphSearch, type GraphViewMode } from "./search";
import { ThreadList } from "./list/thread-list";
import { useMediaQuery } from "@/lib/use-media-query";
import {
  edgeTone,
  ThreadEdge,
  type ThreadFlowEdge,
  WaitEdge,
  type WaitFlowEdge,
} from "./canvas/thread-edge";
import { ThreadNode, type ThreadFlowNode } from "./canvas/thread-node";

const nodeTypes = { thread: ThreadNode };
const edgeTypes = { thread: ThreadEdge, wait: WaitEdge };

type FlowEdge = ThreadFlowEdge | WaitFlowEdge;
// The Controls' fit button. React Flow 13 reads a numeric padding as pixels; a percentage scales
// with the viewport.
const FIT_VIEW_OPTIONS = { padding: "8%", maxZoom: 1 } as const;

export type GraphViewProps = {
  /** One root's graph; omit for every root side by side. */
  rootId?: string;
  /** The route's search params: thread filter, view and focus (W8). */
  search?: GraphSearch;
};

/** The graph page (spec §6.7, W8): the toolbar over one root's graph, or all roots. */
export function GraphView({ rootId, search = {} }: GraphViewProps) {
  const navigate = useNavigate();
  const graph = useGraphSubscription(rootId);
  const roots = useRoots();
  useFreshRoots();
  // Tracker FR-G2: cards read their task's kind and "unblocks N" from the live task list, through
  // one `tasks` topic subscription for the whole page.
  const { projectId } = useActiveProject();
  const cardTasks = useCardTasks(projectId);
  const router = useRouter();
  const threadHref = (node: { id: string; rootId: string }) =>
    router.buildLocation({
      to: "/p/$projectId/r/$rootId/t/$threadId",
      params: { projectId, rootId: node.rootId, threadId: node.id },
    }).href;
  const headTitle = useGraphState(graph, (s) =>
    rootId === undefined ? undefined : s.nodes.get(rootId)?.title,
  );
  const graphLoaded = useGraphState(graph, (s) => s.loaded);
  const nodes = useGraphState(graph, (s) => s.nodes);
  // FR-11a: the tag filter offers every tag on this graph's threads.
  const tags = useMemo(() => tagOptions([...nodes.values()]), [nodes]);
  // Archived, merged and closed trees are put away: none is a picker entry or a tree on All roots.
  // "Show finished sessions" brings merged and closed ones back. The open root always shows.
  const showMerged = search.showMerged === true;
  const graphRoots = useMemo(
    () => pickerRoots(roots.data, { showMerged }),
    [roots.data, showMerged],
  );
  // Both are layout inputs: a refetch that changes neither must not run the layout again.
  const nextHidden = hiddenRootIds(roots.data, rootId, { showMerged });
  const hiddenRoots = useKeptValue(nextHidden, [...nextHidden].join(" "));
  const nextStarted = startedBy(roots.data);
  const started = useKeptValue(nextStarted, [...nextStarted].flat().join(" "));
  const rootMissing =
    rootId !== undefined &&
    graphLoaded &&
    headTitle === undefined &&
    roots.data !== undefined &&
    !roots.data.some((root) => root.id === rootId);

  /** Another root keeps the filter and the view; focus belongs to one root's thread. */
  const showRoot = (target: string | undefined) => {
    const { focus: _focus, ...kept } = search;
    void (target === undefined
      ? navigate({ from: "/p/$projectId", to: "/p/$projectId", search: kept })
      : navigate({
          from: "/p/$projectId",
          to: "/p/$projectId/r/$rootId",
          params: { rootId: target },
          search: kept,
        }));
  };

  const { view: viewParam, focus, ...filter } = search;
  // Phones default to the list (W8); `view=graph` or `view=list` in the URL wins.
  const phone = useMediaQuery(PHONE_QUERY);
  const defaultView: GraphViewMode = phone ? "list" : "graph";
  const view = viewParam ?? defaultView;

  /** Search changes replace the history entry: a reload keeps them, Back skips each keystroke. */
  const setSearch = (next: GraphSearch) => {
    const search = compactSearch(next);
    void (rootId === undefined
      ? navigate({ from: "/p/$projectId", to: "/p/$projectId", search, replace: true })
      : navigate({
          from: "/p/$projectId",
          to: "/p/$projectId/r/$rootId",
          params: { rootId },
          search,
          replace: true,
        }));
  };
  const setFilter = (next: ThreadFilter) => setSearch({ ...next, view: viewParam, focus });
  // Only a view that differs from this screen's default goes in the URL.
  const setView = (next: GraphViewMode) =>
    setSearch({ ...search, view: next === defaultView ? undefined : next });
  // The new-root dialog lives in the toolbar; the empty graph opens it too.
  const [creating, setCreating] = useState(false);
  const createRoot = () => setCreating(true);
  const hasOnlyFinished =
    graphRoots?.length === 0 && (pickerRoots(roots.data, { showMerged: true })?.length ?? 0) > 0;
  const showFinished = hasOnlyFinished
    ? () => setSearch({ ...search, showMerged: true })
    : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 py-3 pr-[max(0.75rem,env(safe-area-inset-right))] pl-[max(0.75rem,env(safe-area-inset-left))]">
      <h1 className="sr-only">Tree</h1>
      {/* The toolbar shares the app header's row (wraps to its own header row below `lg`). */}
      <HeaderSlot>
        <GraphToolbar
          rootId={rootId}
          roots={graphRoots}
          currentRootTitle={headTitle}
          rootMissing={rootMissing}
          onSelectRoot={showRoot}
          onRootCreated={(id) =>
            void navigate({
              from: "/p/$projectId",
              to: "/p/$projectId/r/$rootId",
              params: { rootId: id },
            })
          }
          creating={creating}
          onCreatingChange={setCreating}
        >
          <GraphViewToggle view={view} onChange={setView} />
          <GraphFilter filter={filter} tags={tags} onChange={setFilter} />
        </GraphToolbar>
      </HeaderSlot>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background">
        {rootMissing ? (
          <RootNotFound onShowAll={() => showRoot(undefined)} />
        ) : view === "list" ? (
          <ThreadList
            graph={graph}
            filter={filter}
            hiddenRoots={hiddenRoots}
            started={started}
            onClearFilter={() => setFilter({})}
            onCreateRoot={createRoot}
            onShowFinished={showFinished}
          />
        ) : (
          <CardTasksContext value={cardTasks}>
            <TreeRootsContext value={roots.data}>
              <GraphCanvas
                // A new root gets a fresh canvas, so it fits the view again.
                key={graph.key}
                graph={graph}
                filter={filter}
                hiddenRoots={hiddenRoots}
                started={started}
                onClearFilter={() => setFilter({})}
                onCreateRoot={createRoot}
                onShowFinished={showFinished}
                focus={focus}
                onClearFocus={() => setSearch({ ...search, focus: undefined })}
                onOpenThread={(node) =>
                  void navigate({
                    from: "/p/$projectId",
                    to: "/p/$projectId/r/$rootId/t/$threadId",
                    params: { rootId: node.rootId, threadId: node.id },
                  })
                }
                threadHref={threadHref}
              />
            </TreeRootsContext>
          </CardTasksContext>
        )}
      </div>
    </div>
  );
}

const NO_FILTER: ThreadFilter = {};
const NO_ROOTS: ReadonlySet<string> = new Set();
/** W8: below this width the list is the default view. */
const PHONE_QUERY = "(max-width: 640px)";

type Layout = LayoutResult & {
  readonly edges: FlowEdge[];
};

/** The canvas for one graph subscription, without routing; tests render this. */
export function GraphCanvas({
  graph,
  filter = NO_FILTER,
  hiddenRoots = NO_ROOTS,
  started = NONE_STARTED,
  onClearFilter,
  onCreateRoot,
  onShowFinished,
  focus,
  onClearFocus,
  onOpenThread,
  threadHref,
}: {
  graph: GraphSync;
  /** Dims the cards that don't match; "Hide settled" also removes settled threads (W8). */
  filter?: ThreadFilter;
  /** Roots whose threads are left out of the layout (archived, merged, closed). */
  hiddenRoots?: ReadonlySet<string>;
  /** Sessions drawn under the one that started them. */
  started?: StartedBy;
  onClearFilter?: () => void;
  /** The empty graph's action. */
  onCreateRoot?: () => void;
  /** Set when only finished sessions are left out of an empty graph. */
  onShowFinished?: () => void;
  /** A thread id: fit its ancestors and descendants and dim the rest (W8 "Lineage & graph"). */
  focus?: string;
  onClearFocus?: () => void;
  onOpenThread(node: { id: string; rootId: string }): void;
  /** A thread chat's path, for a card menu's Copy link. */
  threadHref(node: { id: string; rootId: string }): string;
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
    const shown = (id: string) =>
      (keep?.has(id) ?? true) && !hiddenRoots.has(state.nodes.get(id)?.rootId ?? "");
    const nodes = [...state.nodes.values()].filter((node) => shown(node.id));
    // The graph is a tree (thread-structure FR-G1): a node that waits on siblings hangs under the
    // deepest, else under its fork parent. Its other waits are thin side lines.
    const links = [...state.edges.values(), ...startedEdges(started)].filter(
      (edge) => shown(edge.source) && shown(edge.target),
    );
    void layoutGraph({ elk: layoutEngine(), nodes, edges: links }).then((result) => {
      if (!current) return;
      // Side lines come first, so the tree's own lines draw over them.
      const drawn = [
        ...result.side.map((edge) => ({ edge, type: "wait" as const })),
        ...result.tree.map((edge) => ({ edge, type: "thread" as const })),
      ];
      const flowEdges = drawn.map(({ edge, type }): FlowEdge => ({
        id: edge.id,
        type,
        source: edge.source,
        target: edge.target,
        focusable: false,
        selectable: false,
        // Decoration only: the cards carry the structure for assistive tech.
        ariaRole: "presentation",
        domAttributes: { "aria-hidden": true },
      }));
      setLayout({ ...result, edges: flowEdges });
    });
    return () => {
      current = false;
    };
    // `kept` is read through `keep`; it is here so a change to the kept set reruns the layout.
  }, [graph, loaded, topology, hideSettled, kept, hiddenRoots, started]);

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
  if (!anyMatch) return <NoThreadsMatch onClear={onClearFilter} />;
  if (layout.positions.size === 0) {
    return <NoThreadsYet onCreateRoot={onCreateRoot} onShowFinished={onShowFinished} />;
  }
  return (
    <ReactFlowProvider>
      <Canvas
        graph={graph}
        layout={layout}
        filter={filter}
        focus={focus}
        onClearFocus={onClearFocus}
        onOpenThread={onOpenThread}
        threadHref={threadHref}
      />
    </ReactFlowProvider>
  );
}

function Canvas({
  graph,
  layout,
  filter,
  focus,
  onClearFocus,
  onOpenThread,
  threadHref,
}: {
  graph: GraphSync;
  layout: Layout;
  filter: ThreadFilter;
  focus: string | undefined;
  onClearFocus: (() => void) | undefined;
  onOpenThread(node: { id: string; rootId: string }): void;
  threadHref(node: { id: string; rootId: string }): string;
}) {
  const flow = useReactFlow<ThreadFlowNode, FlowEdge>();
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
  // `focus`: the thread's lineage among the laid-out cards. An id that isn't on this graph is no
  // focus, so a stale link never dims everything.
  const focusLineage = useMemo(
    () =>
      focus !== undefined && layout.positions.has(focus) ? lineageOf(focus, layout.tree) : null,
    [focus, layout],
  );
  useEffect(() => {
    view.setState({ focus: focusLineage, focusId: focusLineage === null ? null : (focus ?? null) });
  }, [focusLineage, focus, view]);
  const focusTitle = useGraphState(graph, (s) =>
    focusLineage === null || focus === undefined ? undefined : s.nodes.get(focus)?.title,
  );
  // A deep link with `?focus=` skips the opening camera: `useFocusCamera` places it, and a late
  // opening move would undo it.
  const [openOnMount] = useState(() => focusLineage === null);
  useOpeningCamera({ enabled: openOnMount, positions: layout.positions });
  useFocusCamera({ focus, lineage: focusLineage, positions: layout.positions });

  // Latest props for the stable context callbacks below.
  const latest = useRef({ layout, onOpenThread, threadHref, flow });
  useEffect(() => {
    latest.current = { layout, onOpenThread, threadHref, flow };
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
        if (threadId === null) {
          view.setState({ hoveredId: null, lineage: null, blocking: null });
          return;
        }
        const waitingOn = waitingOnIds(graph.store.getState(), threadId);
        view.setState({
          hoveredId: threadId,
          lineage: lineageOf(threadId, latest.current.layout.tree),
          blocking: waitingOn.length === 0 ? null : new Set(waitingOn),
        });
      },
      open(threadId) {
        const node = graph.store.getState().nodes.get(threadId);
        if (node !== undefined) latest.current.onOpenThread(node);
      },
      href(threadId) {
        const node = graph.store.getState().nodes.get(threadId);
        return node === undefined ? undefined : latest.current.threadHref(node);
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
          <ReactFlow<ThreadFlowNode, FlowEdge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            forceColorMode="dark"
            minZoom={0.1}
            maxZoom={1.5}
            onlyRenderVisibleElements
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable={false}
            edgesFocusable={false}
            elementsSelectable={false}
            deleteKeyCode={null}
            onPaneClick={() => view.setState({ lineage: null, blocking: null })}
            aria-label="Thread graph"
          >
            <Background gap={24} size={1} />
            {focusTitle === undefined ? null : (
              <Panel position="top-left" className="!m-2">
                <div className="flex max-w-[min(28rem,calc(100vw-4rem))] items-center gap-1 rounded-lg border bg-card py-1 pr-1 pl-3 text-xs shadow-sm">
                  <span className="truncate">
                    <span className="text-muted-foreground">Lineage of </span>
                    <span dir="auto" className="font-medium">
                      {focusTitle}
                    </span>
                  </span>
                  {onClearFocus === undefined ? null : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Show the whole graph"
                      onClick={onClearFocus}
                      className="shrink-0"
                    >
                      <XIcon />
                    </Button>
                  )}
                </div>
              </Panel>
            )}
            <Controls showInteractive={false} fitViewOptions={FIT_VIEW_OPTIONS} />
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

/**
 * The camera on first paint: the whole graph when it reads at that size, else the head at a
 * readable zoom (`initialViewport`). Once, when the canvas first has a size; a layout effect, so
 * the default 1:1 viewport never paints.
 */
function useOpeningCamera({
  enabled,
  positions,
}: {
  enabled: boolean;
  positions: LayoutResult["positions"];
}) {
  const flow = useReactFlow();
  const flowStore = useReactFlowStoreApi();
  const sized = useStore(flowStore.viewportStore, (s) => s.width > 0 && s.height > 0);
  const done = useRef(!enabled);
  useLayoutEffect(() => {
    if (!sized || done.current) return;
    const { width, height } = flowStore.viewportStore.getState();
    const target = initialViewport({ positions, width, height });
    if (target === null) return;
    done.current = true;
    void flow.setViewport(target);
  }, [sized, positions, flow, flowStore]);
}

/**
 * `?focus=`: once the canvas has a size, centre the focused card at the zoom that fits its
 * lineage, and again when the focus changes. The first move is instant, so a deep link doesn't
 * drift on load. It waits on the size, not `useNodesInitialized`: with
 * `onlyRenderVisibleElements` the off-screen cards are never measured, so that never turns true.
 */
function useFocusCamera({
  focus,
  lineage,
  positions,
}: {
  focus: string | undefined;
  lineage: ReadonlySet<string> | null;
  positions: LayoutResult["positions"];
}) {
  const flow = useReactFlow();
  const flowStore = useReactFlowStoreApi();
  const sized = useStore(flowStore.viewportStore, (s) => s.width > 0 && s.height > 0);
  const moved = useRef(false);
  useEffect(() => {
    if (!sized || lineage === null || focus === undefined) return;
    const { width, height } = flowStore.viewportStore.getState();
    const target = focusViewport({ focus, lineage, positions, width, height });
    if (target === null) return;
    const animate = moved.current && !reducedMotion();
    moved.current = true;
    void flow.setCenter(target.x, target.y, { zoom: target.zoom, duration: animate ? 200 : 0 });
  }, [sized, lineage, focus, positions, flow, flowStore]);
}

function minimapColor(graph: GraphSync, id: string): string {
  const tone = edgeTone(graph.store.getState().nodes.get(id)?.status);
  // Neutral cards stay quiet on the dark minimap so the coloured ones stand out.
  return tone === "neutral"
    ? "color-mix(in oklab, var(--foreground) 22%, transparent)"
    : `var(--status-${tone})`;
}

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
