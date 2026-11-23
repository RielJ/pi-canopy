import type { GraphEdge, GraphNode, GraphPatchMessage, ThreadStatus } from "@pi-canopy/shared";
import { sampleData } from "./fixtures";

/** A graph node with defaults; override what the test or mock cares about. */
export function graphNode(id: string, overrides: Partial<GraphNode> = {}): GraphNode {
  return {
    id,
    rootId: "r1",
    parentId: null,
    forkGroupId: null,
    kind: "head",
    label: "HEAD",
    title: `Thread ${id}`,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    status: { kind: "idle" },
    modelShortName: "opus",
    unblocks: 0,
    lastActivityAt: 1_700_000_000_000,
    ...overrides,
  };
}

export function graphEdge(kind: GraphEdge["kind"], source: string, target: string): GraphEdge {
  return { id: `${kind}:${source}:${target}`, kind, source, target };
}

/** A `graph.patch` frame; empty lists unless given. */
export function graphPatch(patch: Partial<Omit<GraphPatchMessage, "type">>): GraphPatchMessage {
  return {
    type: "graph.patch",
    reset: false,
    upsertNodes: [],
    removeNodeIds: [],
    upsertEdges: [],
    removeEdgeIds: [],
    ...patch,
  };
}

/** Every status kind, so the mock graph shows each chip and edge colour. */
const STATUSES: readonly ThreadStatus[] = [
  { kind: "building" },
  { kind: "discussing" },
  { kind: "needs_you", cause: "ask_user" },
  { kind: "done" },
  { kind: "idle" },
  { kind: "waiting_on_sibling" },
  { kind: "ready" },
  { kind: "queued", position: 2 },
  { kind: "failed", reason: "Provider returned 529 overloaded" },
  { kind: "completing" },
  { kind: "behind_dep" },
  { kind: "dropped" },
  { kind: "waiting", settled: 1, total: 3 },
  { kind: "archived" },
];

const TOPICS = [
  "Split the sync client",
  "Measure ELK on 500 nodes",
  "Worktree cleanup on drop",
  "Stacked merge conflicts",
  "Ask-user tool schema",
  "Prompt cache key for forks",
  "Archive and restore threads",
  "Keyboard map for the canvas",
  "Recall tool output limits",
  "Model picker defaults",
  "Queue position on reconnect",
  "Summarize long transcripts",
];

const MODELS = ["opus", "sonnet", "gpt-5", null] as const;

/** Deterministic pseudo-random numbers (mulberry32), so the mock graph is the same on every load. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface MockGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/**
 * Grow a root's graph to `count` nodes: each thread gets up to four children (forks in one fork
 * group, sometimes a side quest), and siblings in a group often depend on each other in a chain.
 * `seedNodes` are kept as is and grown from; `unblocks` is computed per FR-13.
 */
export function growRootGraph({
  rootId,
  count,
  seed,
  now,
  seedNodes = [],
}: {
  rootId: string;
  count: number;
  seed: number;
  now: number;
  seedNodes?: GraphNode[];
}): MockGraph {
  const next = random(seed);
  const nodes: GraphNode[] = [...seedNodes];
  const edges: GraphEdge[] = [];
  if (nodes.length === 0) {
    nodes.push(graphNode(rootId, { rootId, title: `Root ${rootId}`, lastActivityAt: now }));
  }
  for (const node of nodes) {
    if (node.parentId !== null) edges.push(graphEdge("parent", node.parentId, node.id));
  }
  let cursor = 0;
  while (nodes.length < count && cursor < nodes.length) {
    const parent = nodes[cursor];
    cursor += 1;
    if (parent === undefined) break;
    const childCount = Math.min(count - nodes.length, 1 + Math.floor(next() * 4));
    const forkGroupId = childCount > 1 ? `fg-${parent.id}` : null;
    let previous: GraphNode | undefined;
    for (let i = 0; i < childCount; i += 1) {
      const n = nodes.length;
      const status = STATUSES[Math.floor(next() * STATUSES.length)] ?? { kind: "idle" };
      const sideQuest = next() < 0.15;
      const draft = status.kind === "ready" || status.kind === "waiting_on_sibling";
      const mode = next() < 0.4 ? "build" : "discuss";
      const child = graphNode(`${rootId}-n${n}`, {
        rootId,
        parentId: parent.id,
        forkGroupId: sideQuest ? null : forkGroupId,
        kind: sideQuest ? "side_quest" : "fork",
        label: draft ? "DRAFT" : "THREAD",
        title: `${TOPICS[n % TOPICS.length] ?? "Thread"} (${n})`,
        mode,
        lifecycle: lifecycleFor(status, draft),
        archived: status.kind === "archived",
        status,
        modelShortName: MODELS[n % MODELS.length] ?? null,
        lastActivityAt: now - n * 60_000,
      });
      nodes.push(child);
      edges.push(graphEdge("parent", parent.id, child.id));
      if (previous !== undefined && next() < 0.5) {
        edges.push(graphEdge("dependency", previous.id, child.id));
      }
      previous = child;
    }
  }
  return { nodes: withUnblocks(nodes, edges), edges };
}

function lifecycleFor(status: ThreadStatus, draft: boolean): GraphNode["lifecycle"] {
  if (status.kind === "done") return "completed";
  if (status.kind === "dropped") return "dropped";
  return draft ? "draft" : "active";
}

/** FR-13: distinct transitive dependents that are not Done; dropped or done threads unblock nothing. */
function withUnblocks(nodes: GraphNode[], edges: GraphEdge[]): GraphNode[] {
  const dependents = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.kind !== "dependency") continue;
    dependents.set(edge.source, [...(dependents.get(edge.source) ?? []), edge.target]);
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const settled = (node: GraphNode | undefined) =>
    node === undefined || node.status.kind === "done" || node.status.kind === "dropped";
  return nodes.map((node) => {
    if (settled(node)) return { ...node, unblocks: 0 };
    const seen = new Set<string>();
    const stack = [...(dependents.get(node.id) ?? [])];
    while (stack.length > 0) {
      const id = stack.pop();
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      stack.push(...(dependents.get(id) ?? []));
    }
    const unblocks = [...seen].filter((id) => !settled(byId.get(id))).length;
    return { ...node, unblocks };
  });
}

/** Root id of the 500-node graph used for the §6.7 performance check (`/r/stress-500/graph`). */
export const STRESS_ROOT_ID = "stress-500";

/** Root id of a head with one branch per status kind (`/r/status-gallery`), for chip checks. */
export const STATUS_ROOT_ID = "status-gallery";

/**
 * A head with one fork per status kind, each in the same fork group. Served for `STATUS_ROOT_ID`
 * only while the fixtures have no root with that id; delete it once they do.
 */
function statusGallery(now: number): MockGraph {
  const head = graphNode(STATUS_ROOT_ID, {
    rootId: STATUS_ROOT_ID,
    title: "Every status",
    lastActivityAt: now,
  });
  const branches = STATUSES.map((status, n) => {
    const draft = status.kind === "ready" || status.kind === "waiting_on_sibling";
    return graphNode(`${STATUS_ROOT_ID}-${status.kind}`, {
      rootId: STATUS_ROOT_ID,
      parentId: STATUS_ROOT_ID,
      forkGroupId: `fg-${STATUS_ROOT_ID}`,
      kind: "fork",
      label: draft ? "DRAFT" : "THREAD",
      title: TOPICS[n % TOPICS.length] ?? "Thread",
      lifecycle: lifecycleFor(status, draft),
      archived: status.kind === "archived",
      status,
      modelShortName: MODELS[n % MODELS.length] ?? null,
      lastActivityAt: now - n * 60_000,
    });
  });
  const nodes = [head, ...branches];
  const edges = branches.map((branch) => graphEdge("parent", STATUS_ROOT_ID, branch.id));
  return { nodes: withUnblocks(nodes, edges), edges };
}

/**
 * Dependency edges between fixture threads. `ChatListItem` carries no dependencies, so the mock
 * names them here; a pair whose threads are not in the fixtures is skipped.
 */
const FIXTURE_DEPENDENCIES: readonly (readonly [string, string])[] = [
  // The chat list waits on the router pick before building ("Queued" behind "Discussing").
  ["t-router", "t-build-list"],
];

/**
 * The graph `just mock` serves: every root in `./fixtures` (the same threads the chat list
 * shows), 500 nodes for `STRESS_ROOT_ID`, and one branch per status for `STATUS_ROOT_ID` (from the
 * fixtures when they have that root, else synthetic and off the all-roots graph). `rootId`
 * undefined is the all-roots graph.
 */
export function mockGraphPatch(rootId: string | undefined, now: number): GraphPatchMessage {
  const graphs = mockGraphs(now);
  let picked: MockGraph[];
  if (rootId === undefined) picked = [...graphs.values()];
  else if (rootId === STRESS_ROOT_ID)
    picked = [growRootGraph({ rootId, count: 500, seed: 500, now })];
  else if (rootId === STATUS_ROOT_ID && !graphs.has(rootId)) picked = [statusGallery(now)];
  else picked = [graphs.get(rootId)].filter((graph) => graph !== undefined);
  return graphPatch({
    // The client routes a patch to its topic by `rootId`; the all-roots topic has none.
    ...(rootId === undefined ? {} : { rootId }),
    reset: true,
    upsertNodes: picked.flatMap((graph) => graph.nodes),
    upsertEdges: picked.flatMap((graph) => graph.edges),
  });
}

/** One graph per fixture root, in fixture order, so the graph matches the chat list. */
function mockGraphs(now: number): Map<string, MockGraph> {
  const seeds = sampleData(now).threads.map((thread): GraphNode =>
    graphNode(thread.id, {
      rootId: thread.rootId,
      parentId: thread.parentId,
      forkGroupId:
        thread.parentId === null || thread.kind === "side_quest" ? null : `fg-${thread.parentId}`,
      kind: thread.kind,
      label: thread.kind === "head" ? "HEAD" : thread.messageCount === 0 ? "DRAFT" : "THREAD",
      title: thread.title,
      mode: thread.mode,
      lifecycle: thread.lifecycle,
      archived: thread.archived,
      status: thread.status,
      lastActivityAt: thread.lastActivityAt,
    }),
  );
  const ids = new Set(seeds.map((node) => node.id));
  const dependencies = FIXTURE_DEPENDENCIES.filter(
    ([source, target]) => ids.has(source) && ids.has(target),
  ).map(([source, target]) => graphEdge("dependency", source, target));
  const byRoot = new Map<string, GraphNode[]>();
  for (const node of seeds) byRoot.set(node.rootId, [...(byRoot.get(node.rootId) ?? []), node]);
  const graphs = new Map<string, MockGraph>();
  for (const [rootId, nodes] of byRoot) {
    const inRoot = new Set(nodes.map((node) => node.id));
    const edges = [
      ...nodes.flatMap((node) =>
        node.parentId === null ? [] : [graphEdge("parent", node.parentId, node.id)],
      ),
      ...dependencies.filter((edge) => inRoot.has(edge.target)),
    ];
    graphs.set(rootId, { nodes: withUnblocks(nodes, edges), edges });
  }
  return graphs;
}
