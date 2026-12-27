import type { TreeEdge as WireEdge, TreeNode as WireNode } from "@pi-canopy/shared/tree/tree";

export type TreeNode = Pick<WireNode, "id" | "rootId">;
export type TreeEdge = Pick<WireEdge, "id" | "kind" | "source" | "target">;

/**
 * The tree the graph lays out and draws: one edge into each node that has a parent on screen
 * (thread-structure FR-G1).
 *
 * - A node that waits on exactly one node, and that node is its sibling (same fork parent),
 *   hangs under it, so a chain of "waits on" reads top to bottom and the path back to the HEAD
 *   still runs through the shared parent.
 * - A node that waits on several siblings stays beside them with no edge between them; its
 *   status chip counts the wait instead ("Waiting n/m").
 * - Any other node keeps its fork parent.
 *
 * A session that another one started has a parent edge from its starter, in another root.
 *
 * Only shown dependencies in the node's own root count. Bad data can hold a cycle; a candidate
 * already on the current walk is skipped, so the result is always a forest.
 */
export function treeEdges({
  nodes,
  edges,
}: {
  nodes: Iterable<TreeNode>;
  edges: Iterable<TreeEdge>;
}): TreeEdge[] {
  const rootOf = new Map<string, string>();
  for (const node of nodes) rootOf.set(node.id, node.rootId);
  const sameRoot = (edge: TreeEdge) => {
    const root = rootOf.get(edge.source);
    return root !== undefined && root === rootOf.get(edge.target);
  };

  const forkParent = new Map<string, TreeEdge>();
  const waitsOn = new Map<string, TreeEdge[]>();
  for (const edge of edges) {
    if (edge.kind === "parent") {
      if (!rootOf.has(edge.source) || !rootOf.has(edge.target)) continue;
      if (!forkParent.has(edge.target)) forkParent.set(edge.target, edge);
    } else if (sameRoot(edge)) {
      waitsOn.set(edge.target, [...(waitsOn.get(edge.target) ?? []), edge]);
    }
  }

  /** The one sibling `id` waits on, as the edge from it; undefined otherwise. */
  const siblingWait = (id: string): TreeEdge | undefined => {
    const waits = waitsOn.get(id) ?? [];
    const only = waits.length === 1 ? waits[0] : undefined;
    const parent = forkParent.get(id)?.source;
    if (only === undefined || parent === undefined) return undefined;
    return forkParent.get(only.source)?.source === parent ? only : undefined;
  };

  const chosen = new Map<string, TreeEdge | null>();
  const walking = new Set<string>();
  const choose = (id: string): void => {
    if (chosen.has(id)) return;
    walking.add(id);
    let best: TreeEdge | null = null;
    for (const candidate of [siblingWait(id), forkParent.get(id)]) {
      if (candidate === undefined || walking.has(candidate.source)) continue;
      choose(candidate.source);
      best = candidate;
      break;
    }
    walking.delete(id);
    chosen.set(id, best);
  };

  const tree: TreeEdge[] = [];
  for (const id of rootOf.keys()) {
    choose(id);
    const edge = chosen.get(id);
    if (edge !== undefined && edge !== null) tree.push(edge);
  }
  return tree;
}
