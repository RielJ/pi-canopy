import type { GraphEdge, GraphNode } from "@pi-canopy/shared/api/views";

export type TreeNode = Pick<GraphNode, "id" | "rootId">;
export type TreeEdge = Pick<GraphEdge, "id" | "kind" | "source" | "target">;

/**
 * The tree the graph lays out and draws: one edge into each node that has a parent on screen.
 * A node that waits on other nodes hangs under the node it waits on, so a chain of "waits on"
 * reads top to bottom. When it waits on several, it hangs under the deepest of them (the first
 * listed on a tie), so it sits below all of them. A node that waits on nothing shown in its own
 * root keeps its fork parent. Both ends of every edge are shown and in the same root.
 *
 * Bad data can hold a cycle; a candidate already on the current walk is skipped, so the result
 * is always a forest.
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
    if (!sameRoot(edge)) continue;
    if (edge.kind === "parent") {
      if (!forkParent.has(edge.target)) forkParent.set(edge.target, edge);
    } else {
      waitsOn.set(edge.target, [...(waitsOn.get(edge.target) ?? []), edge]);
    }
  }

  const chosen = new Map<string, TreeEdge | null>();
  const depth = new Map<string, number>();
  const walking = new Set<string>();
  const depthOf = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    walking.add(id);
    let best: TreeEdge | null = null;
    let bestDepth = -1;
    for (const edge of waitsOn.get(id) ?? []) {
      if (walking.has(edge.source)) continue;
      const d = depthOf(edge.source);
      if (d > bestDepth) {
        best = edge;
        bestDepth = d;
      }
    }
    if (best === null) {
      const fork = forkParent.get(id);
      if (fork !== undefined && !walking.has(fork.source)) {
        best = fork;
        bestDepth = depthOf(fork.source);
      }
    }
    walking.delete(id);
    chosen.set(id, best);
    const result = best === null ? 0 : bestDepth + 1;
    depth.set(id, result);
    return result;
  };

  const tree: TreeEdge[] = [];
  for (const id of rootOf.keys()) {
    depthOf(id);
    const edge = chosen.get(id);
    if (edge !== undefined && edge !== null) tree.push(edge);
  }
  return tree;
}
