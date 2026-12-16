/**
 * Pi trees on the canvas (option1-rewrite.md, "Live UI path"): `GraphNode`s and parent edges built
 * from the `trees` and `nodes` rows, merged with the Durable graph by the sync feature. A node's
 * root is its tree's HEAD (node 1), addressed by its `pt_` id.
 *
 * The rows hold less than a Durable thread doc: no lifecycle, dependencies, asks or gates yet. Those
 * fields read as a fresh active node until later slices store them.
 */
import type { GraphEdge, GraphNode } from "@pi-canopy/shared/api/views";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { isPiThreadId } from "../ids";
import type { NodeRow, TreeRow, TreeRows } from "../tree-rows";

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

function graphNode(tree: TreeRow, node: NodeRow, rootId: string): GraphNode {
  const mode = BUILD_ROLES.has(node.role) ? "build" : "discuss";
  const head = node.nodeNo === 1;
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
    lifecycle: "active",
    archived: tree.archived,
    archivedInTree: tree.archived,
    status: tree.archived ? { kind: "archived" } : statusOf(node, mode),
    modelShortName: null,
    unblocks: 0,
    lastActivityAt: node.createdAt,
  };
}

/** Every pi tree's nodes and parent edges. */
export function buildPiGraph(rows: Pick<TreeRows, "trees" | "nodes">): PiGraph {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  for (const tree of rows.trees()) {
    const members = rows.nodes(tree.id);
    const root = members.find((node) => node.nodeNo === 1);
    if (root === undefined) continue;
    for (const node of members) {
      nodes.set(node.id, graphNode(tree, node, root.id));
      if (node.parentId !== undefined) {
        const id = `parent:${node.parentId}:${node.id}`;
        edges.set(id, { id, kind: "parent", source: node.parentId, target: node.id });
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
