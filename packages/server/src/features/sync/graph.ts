/**
 * The graph the canvas draws (spec §5.4 `GraphResponse`, §5.5 `graph.patch`), built from the thread
 * projection, and the patch between two builds. Deleted threads are left out; archived ones stay,
 * flagged, so the client decides whether to show them. `archivedInTree` and `closed` derive from
 * ancestors, so archiving or closing a tree changes, and patches, every node below it.
 */
import type { GateRecord } from "@pi-canopy/shared/gate/gate";
import type { ModelRef } from "@earendil-works/pi-durable";
import type { GraphEdge, GraphNode } from "@pi-canopy/shared/api/views";
import type { GraphPatchMessage } from "@pi-canopy/shared/sync/messages";
import {
  isBlockingDependency,
  isRetired,
  type OpenAsk,
} from "@/features/threads/lifecycle/derive-status";
import { reopenCount } from "@pi-canopy/shared/threads/thread-doc";
import { threadAutoStart, threadTags } from "@pi-canopy/shared/threads/thread-fields";
import type { ProjectedThread, ThreadProjection } from "@/features/threads/views/projection";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { descendantIds, isSettledBranch } from "@/features/threads/forks/fork-groups";
import { chainMembers } from "@/features/runs/chain/chain";
import { liveShortIds, shortIdOf } from "@/features/threads/views/short-ids";
import { closedViewOf, isArchivedInTree, treeWaitOf } from "@/features/threads/views/views";

export type Graph = {
  readonly nodes: ReadonlyMap<string, GraphNode>;
  readonly edges: ReadonlyMap<string, GraphEdge>;
};

export type GraphOptions = {
  /**
   * FR-14 card footer: the short name of a thread's model. `undefined` means the thread follows
   * the host default; null means there is no name to show.
   */
  readonly modelShortName: (model: ModelRef | undefined) => string | null;
};

/** The graph options the server runs with: a thread's model, else the default, by short name. */
export function graphOptionsFor({
  defaultModelId,
  shortName,
}: {
  defaultModelId: string | undefined;
  shortName: (modelId: string) => string;
}): GraphOptions {
  return {
    modelShortName: (model) => {
      const id = model?.modelId ?? defaultModelId;
      return id === undefined ? null : shortName(id);
    },
  };
}

function labelOf(thread: ProjectedThread): GraphNode["label"] {
  if (thread.doc.kind === "head") return "HEAD";
  return thread.messageCount === 0 ? "DRAFT" : "THREAD";
}

/**
 * FR-13 for every thread at once: the number of distinct threads that list it in `dependsOn` and
 * still wait (`isBlockingDependency`: not Done, dropped, or deleted). Direct dependents only: a
 * thread further down a chain is counted by the thread it waits on. A dropped or deleted thread
 * waits on nothing, so its dependency edges are skipped, and it itself unblocks 0.
 */
function unblocksOf(live: readonly ProjectedThread[]): Map<string, number> {
  const dependents = new Map<string, string[]>();
  for (const thread of live) {
    if (isRetired(thread.doc)) continue;
    for (const dep of thread.doc.dependsOn) {
      const list = dependents.get(dep);
      if (list === undefined) dependents.set(dep, [thread.id]);
      else list.push(thread.id);
    }
  }
  const waiting = new Set(
    live.filter((thread) => isBlockingDependency(thread.doc)).map((t) => t.id),
  );
  const counts = new Map<string, number>();
  for (const thread of live) {
    if (isRetired(thread.doc)) {
      counts.set(thread.id, 0);
      continue;
    }
    const direct = new Set(dependents.get(thread.id) ?? []);
    counts.set(thread.id, [...direct].filter((id) => waiting.has(id)).length);
  }
  return counts;
}

/** Thread-structure FR-G4: the brief's first non-blank line, trimmed; undefined without one. */
function goalOf(brief: string | null): string | undefined {
  return brief
    ?.split("\n")
    .map((part) => part.trim())
    .find((part) => part !== "");
}

/** Every live thread as a node, with its parent and dependency edges (both ends live). */
/** The node's open ask between nodes, for the graph (C5b); nothing when none is open. */
/** Tree workflow U1: the gate line's data; the first failed command, when one failed. */
export function gateOf(doc: { readonly gate?: GateRecord | undefined }): Pick<GraphNode, "gate"> {
  if (doc.gate === undefined) return {};
  const [first] = doc.gate.failed;
  return {
    gate: {
      result: doc.gate.result,
      ...(first === undefined ? {} : { failed: first.command }),
      ...(doc.gate.reused === undefined ? {} : { reused: doc.gate.reused }),
    },
  };
}

/** Tree workflow U6: the node's chain step, and the earlier node it waits for. */
export function chainOf(
  projection: Pick<ThreadProjection, "thread" | "threads">,
  thread: Pick<ProjectedThread, "doc">,
): Pick<GraphNode, "chain"> {
  const chain = thread.doc.chain;
  if (chain === undefined) return {};
  const before = chainMembers(projection, thread).find(
    (member) =>
      (member.doc.chain?.index ?? 0) < chain.index && member.doc.lifecycle !== "completed",
  );
  return {
    chain: {
      step: chain.index + 1,
      of: chain.length,
      ...(before === undefined ? {} : { after: { id: before.id, title: before.doc.title } }),
    },
  };
}

function askOf(open: OpenAsk | null): Pick<GraphNode, "ask"> {
  return open === null ? {} : { ask: open.view };
}

/** Multi-tree Grow FR-V3: a waiting root HEAD's blockers; nothing on any other node. */
function waitsForOf(
  projection: ThreadProjection,
  thread: ProjectedThread,
): Pick<GraphNode, "waitsFor"> {
  if (thread.id !== thread.doc.rootId) return {};
  const waitsFor = treeWaitOf(projection, thread);
  return waitsFor === undefined ? {} : { waitsFor };
}

/**
 * Each thread's number in its tree: the HEAD is 1 and the rest follow in creation order (then id
 * order, for rows written in the same millisecond). Pass every thread, deleted ones too: a deleted
 * node keeps its number, so no number moves to another node.
 */
export function treeNumbers(threads: readonly ProjectedThread[]): Map<string, number> {
  const byRoot = new Map<string, ProjectedThread[]>();
  for (const thread of threads) {
    const tree = byRoot.get(thread.doc.rootId);
    if (tree === undefined) byRoot.set(thread.doc.rootId, [thread]);
    else tree.push(thread);
  }
  // Thread ids are decimal conversation ids: a shorter one is a smaller number.
  const byId = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
  const numbers = new Map<string, number>();
  for (const [rootId, tree] of byRoot) {
    tree.sort(
      (a, b) =>
        Number(b.id === rootId) - Number(a.id === rootId) ||
        a.doc.createdAt - b.doc.createdAt ||
        byId(a.id, b.id),
    );
    tree.forEach((thread, index) => numbers.set(thread.id, index + 1));
  }
  return numbers;
}

/**
 * The threads a node waits on, by the same rule its status came from (`deriveStatus`): its open
 * dependencies, the unsettled branches of its open group (a Done sub-head: of every descendant),
 * or the node or parent its ask went to. Empty for any other status.
 */
export function waitingOnOf(
  projection: ThreadProjection,
  thread: ProjectedThread,
  status: ThreadStatus,
): string[] {
  const rowOf = (id: string) => projection.thread(id)?.doc;
  switch (status.kind) {
    case "waiting_on_sibling":
      return thread.doc.dependsOn.filter((id) => isBlockingDependency(rowOf(id)));
    case "waiting_on_node":
      return [status.nodeId];
    case "waiting_on_parent":
      return thread.doc.parentId === null ? [] : [thread.doc.parentId];
    case "waiting": {
      // Tree workflow U1: a Done sub-head waits on every descendant, any other on its open group.
      const ids =
        thread.doc.lifecycle === "completed"
          ? descendantIds(thread.id, (id) => projection.forkGroups(id))
          : (projection.forkGroups(thread.id).find((group) => group.state === "open")?.branchIds ??
            []);
      return ids.filter((id) => !isSettledBranch(rowOf(id)));
    }
    default:
      return [];
  }
}

export function buildGraph(projection: ThreadProjection, options: GraphOptions): Graph {
  const live = projection.threads().filter((thread) => thread.doc.deletedAt === undefined);
  const ids = new Set(live.map((thread) => thread.id));
  const unblocks = unblocksOf(live);
  const shortIds = liveShortIds(projection);
  const numbers = treeNumbers(projection.threads());
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  for (const thread of live) {
    const status = projection.status(thread.id);
    if (status === undefined) continue;
    const { doc } = thread;
    const goal = goalOf(doc.brief);
    const reopens = reopenCount(doc.verdicts);
    const number = numbers.get(thread.id);
    const waitingOn = waitingOnOf(projection, thread, status);
    // Only the view's fields: the runtime's entries also carry the server's task handle.
    const approvals = projection
      .runtime(thread.id)
      .approvals.map(({ taskId, callId, tool, reason, detail }) => ({
        taskId,
        callId,
        tool,
        reason,
        detail,
      }));
    nodes.set(thread.id, {
      id: thread.id,
      shortId: shortIdOf(shortIds, thread.id),
      ...(number === undefined ? {} : { number }),
      ...(waitingOn.length === 0 ? {} : { waitingOn }),
      rootId: doc.rootId,
      parentId: doc.parentId,
      forkGroupId: doc.forkGroupId,
      kind: doc.kind,
      label: labelOf(thread),
      title: doc.title,
      ...(goal === undefined ? {} : { goal }),
      ...(reopens === 0 ? {} : { reopens }),
      mode: doc.mode,
      lifecycle: doc.lifecycle,
      archived: doc.archived,
      archivedInTree: isArchivedInTree(projection, thread),
      ...closedViewOf(projection, thread),
      status,
      modelShortName: options.modelShortName(thread.model),
      unblocks: unblocks.get(thread.id) ?? 0,
      tags: [...threadTags(doc)],
      autoStart: threadAutoStart(doc),
      lastActivityAt: thread.lastActivityAt,
      ...(doc.taskId === undefined ? {} : { taskId: doc.taskId }),
      ...(approvals.length === 0 ? {} : { approvals }),
      ...askOf(projection.runtime(thread.id).openAsk),
      ...gateOf(doc),
      ...chainOf(projection, thread),
      ...waitsForOf(projection, thread),
    });
    if (doc.parentId !== null && ids.has(doc.parentId)) {
      const id = `parent:${doc.parentId}:${thread.id}`;
      edges.set(id, { id, kind: "parent", source: doc.parentId, target: thread.id });
    }
    for (const dep of doc.dependsOn) {
      if (!ids.has(dep)) continue;
      const id = `dependency:${dep}:${thread.id}`;
      edges.set(id, { id, kind: "dependency", source: dep, target: thread.id });
    }
  }
  return { nodes, edges };
}

/**
 * The part of `graph` under one root, or all of it when `rootId` is undefined. `keepRoot`, when
 * set, also drops the roots it rejects (a project scope, loop factory FR-P4).
 */
export function scopeGraph(
  graph: Graph,
  rootId: string | undefined,
  keepRoot?: (rootId: string) => boolean,
): Graph {
  if (rootId === undefined && keepRoot === undefined) return graph;
  const nodes = new Map(
    [...graph.nodes].filter(
      ([, node]) =>
        (rootId === undefined || node.rootId === rootId) &&
        (keepRoot === undefined || keepRoot(node.rootId)),
    ),
  );
  const edges = new Map(
    [...graph.edges].filter(([, edge]) => nodes.has(edge.source) && nodes.has(edge.target)),
  );
  return { nodes, edges };
}

export const EMPTY_GRAPH: Graph = { nodes: new Map(), edges: new Map() };

/**
 * A node's JSON, kept for as long as the node object lives. A flush compares every node of every
 * subscription with the one it sent before, and the sent one is the previous flush's object, so
 * each node is serialized once instead of twice per subscription. Nodes are never mutated.
 */
const serialized = new WeakMap<GraphNode, string>();

function jsonOf(node: GraphNode): string {
  let json = serialized.get(node);
  if (json === undefined) {
    json = JSON.stringify(node);
    serialized.set(node, json);
  }
  return json;
}

/**
 * The `graph.patch` that turns `before` into `after`, or undefined when nothing changed. Nodes
 * compare by value; a node that changed is upserted whole.
 */
export function diffGraph({
  before,
  after,
  rootId,
  reset,
}: {
  before: Graph;
  after: Graph;
  rootId: string | undefined;
  reset: boolean;
}): GraphPatchMessage | undefined {
  const upsertNodes = [...after.nodes.values()].filter((node) => {
    const old = before.nodes.get(node.id);
    return old !== node && (old === undefined || jsonOf(old) !== jsonOf(node));
  });
  const removeNodeIds = [...before.nodes.keys()].filter((id) => !after.nodes.has(id));
  const upsertEdges = [...after.edges.values()].filter((edge) => !before.edges.has(edge.id));
  const removeEdgeIds = [...before.edges.keys()].filter((id) => !after.edges.has(id));
  const empty =
    upsertNodes.length + removeNodeIds.length + upsertEdges.length + removeEdgeIds.length === 0;
  if (empty && !reset) return undefined;
  return {
    type: "graph.patch",
    ...(rootId === undefined ? {} : { rootId }),
    reset,
    upsertNodes,
    removeNodeIds,
    upsertEdges,
    removeEdgeIds,
  };
}
