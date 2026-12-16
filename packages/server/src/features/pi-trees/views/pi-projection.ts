/**
 * Pi trees on the canvas (option1-rewrite.md, "Live UI path"): `GraphNode`s and parent edges built
 * from the `trees` and `nodes` rows, merged with the Durable graph by the sync feature. A node's
 * root is its tree's HEAD (node 1), addressed by its `pt_` id.
 *
 * Dependencies come from the `pi.child` documents (`children/children.ts`): a dependency edge per
 * open dependency, `waitingOn` on the child that waits, and `unblocks` counting direct dependents
 * only. A node with open cards (`cards/node-cards.ts`) reads as `needs_you` and carries its
 * approval cards as `approvals`. The rows hold no lifecycle or gates yet; those read as a fresh
 * active node until later slices store them.
 */
import type { ClosedTreeView, GraphEdge, GraphNode } from "@pi-canopy/shared/api/views";
import type { BackgroundRunBadge } from "@pi-canopy/shared/background-runs/background-run";
import type { PendingApproval } from "@pi-canopy/shared/threads/approval";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import type { StoredEntry } from "@/features/engine/ports/tree-store";
import { type ChildLinks, childLinks, isSettled, type PiChild } from "../children/children";
import { isPiThreadId } from "../ids";
import type { NodeRow, TreeRow, TreeRows } from "../tree-rows";

/** A tree's child documents, by its root node id. */
export type ChildReader = (treeId: string) => readonly StoredEntry<PiChild>[];

/** A node's open cards, as the graph shows them. */
export interface CardReader {
  needsYou(nodeId: string): "approval" | "ask_user" | undefined;
  pendingApprovals(nodeId: string): PendingApproval[];
}

/** A closed tree's Close record, by its root node id; undefined while it is open. */
export type ClosedReader = (rootId: string) => ClosedTreeView | undefined;

/** What the graph reads besides the rows. Each one reads as "none" when left out. */
export interface PiGraphReaders {
  readonly children: ChildReader;
  readonly cards: CardReader;
  readonly closedOf: ClosedReader;
  /** A node's live background runs (`engine/background`). */
  readonly backgroundRuns: (nodeId: string) => readonly BackgroundRunBadge[] | undefined;
}

const NO_READERS: PiGraphReaders = {
  children: () => [],
  cards: { needsYou: () => undefined, pendingApprovals: () => [] },
  closedOf: () => undefined,
  backgroundRuns: () => undefined,
};

export type PiGraph = {
  readonly nodes: ReadonlyMap<string, GraphNode>;
  readonly edges: ReadonlyMap<string, GraphEdge>;
};

const BUILD_ROLES = new Set<NodeRow["role"]>(["feature_build", "plain_build"]);

function statusOf(node: NodeRow, mode: GraphNode["mode"]): ThreadStatus {
  switch (node.status) {
    case "running":
      return { kind: mode === "build" ? "building" : "discussing" };
    case "interrupted":
      return { kind: "failed", reason: "interrupted" };
    case "waiting":
    case "idle":
    case "closed":
      return { kind: "idle" };
    default: {
      const unhandled: never = node.status;
      return unhandled;
    }
  }
}

function graphNode(
  tree: TreeRow,
  node: NodeRow,
  rootId: string,
  child: {
    readonly doc?: PiChild;
    readonly links?: ChildLinks;
    /** 1-based place among ready children waiting for a wave slot. */
    readonly queued?: number;
  },
  readers: Pick<PiGraphReaders, "cards" | "backgroundRuns">,
  closed: ClosedTreeView | undefined,
): GraphNode {
  const { cards } = readers;
  const backgroundRuns = readers.backgroundRuns(node.id);
  const mode = BUILD_ROLES.has(node.role) ? "build" : "discuss";
  const head = node.nodeNo === 1;
  const waitingOn = child.links?.waitingOn ?? [];
  const needsYou = cards.needsYou(node.id);
  const approvals = cards.pendingApprovals(node.id);
  const dropped = child.doc?.state === "dropped";
  const status: ThreadStatus = tree.archived
    ? { kind: "archived" }
    : dropped
      ? { kind: "dropped" }
      : needsYou !== undefined
        ? { kind: "needs_you", cause: needsYou }
        : child.doc?.state === "done"
          ? { kind: "done" }
          : waitingOn.length > 0
            ? { kind: "waiting_on_sibling" }
            : child.queued !== undefined
              ? { kind: "queued", position: child.queued }
              : statusOf(node, mode);
  return {
    id: node.id,
    number: node.nodeNo,
    rootId,
    parentId: node.parentId ?? null,
    forkGroupId: null,
    kind: head ? "head" : "fork",
    // A node whose session never opened has no messages yet.
    label: head ? "HEAD" : node.sessionFile === undefined ? "DRAFT" : "THREAD",
    title: node.title,
    mode,
    lifecycle: dropped ? "dropped" : "active",
    archived: tree.archived,
    archivedInTree: tree.archived,
    status,
    modelShortName: null,
    unblocks:
      child.doc === undefined || !isSettled(child.doc.state)
        ? (child.links?.unblocks.length ?? 0)
        : 0,
    lastActivityAt: node.createdAt,
    ...(waitingOn.length > 0 ? { waitingOn: [...waitingOn] } : {}),
    ...(approvals.length > 0 ? { approvals } : {}),
    ...(backgroundRuns === undefined || backgroundRuns.length === 0
      ? {}
      : { backgroundRuns: [...backgroundRuns] }),
    ...(closed === undefined ? {} : { closed }),
  };
}

/** Every pi tree's nodes, parent edges and dependency edges. */
export function buildPiGraph(
  rows: Pick<TreeRows, "trees" | "nodes">,
  given: Partial<PiGraphReaders> = {},
): PiGraph {
  const readers: PiGraphReaders = { ...NO_READERS, ...given };
  const { children, closedOf } = readers;
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  for (const tree of rows.trees()) {
    const members = rows.nodes(tree.id);
    const root = members.find((node) => node.nodeNo === 1);
    if (root === undefined) continue;
    const docs = children(root.id).toSorted((a, b) => a.value.order - b.value.order);
    const byId = new Map(docs.map((entry) => [entry.key, entry.value]));
    const links = childLinks(docs);
    const queue = docs
      .filter(({ key, value }) => value.state === "waiting" && !links.get(key)?.waitingOn.length)
      .map(({ key }) => key);
    const present = new Set<string>(members.map((node) => node.id));
    const closed = closedOf(root.id);
    for (const node of members) {
      const own = links.get(node.id);
      const doc = byId.get(node.id);
      const queued = queue.indexOf(node.id);
      nodes.set(
        node.id,
        graphNode(
          tree,
          node,
          root.id,
          {
            ...(doc === undefined ? {} : { doc }),
            ...(own === undefined ? {} : { links: own }),
            ...(queued === -1 ? {} : { queued: queued + 1 }),
          },
          readers,
          closed,
        ),
      );
      if (node.parentId !== undefined) {
        const id = `parent:${node.parentId}:${node.id}`;
        edges.set(id, { id, kind: "parent", source: node.parentId, target: node.id });
      }
      for (const dep of doc?.dependsOn ?? []) {
        if (!present.has(dep)) continue;
        const id = `dependency:${dep}:${node.id}`;
        edges.set(id, { id, kind: "dependency", source: dep, target: node.id });
      }
    }
  }
  return { nodes, edges };
}

/** The project a pi tree belongs to, by its root (HEAD) id; undefined for any other id. */
export function piProjectOf(
  rows: Pick<TreeRows, "node" | "tree">,
  rootId: string,
): string | undefined {
  if (!isPiThreadId(rootId)) return undefined;
  const node = rows.node(rootId);
  return node === undefined ? undefined : rows.tree(node.treeId)?.projectId;
}
