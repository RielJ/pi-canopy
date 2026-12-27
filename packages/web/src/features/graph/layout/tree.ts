import type { TreeEdge as WireEdge, TreeNode as WireNode } from "@pi-canopy/shared/tree/tree";

export type TreeNode = Pick<WireNode, "id" | "rootId">;
export type TreeEdge = Pick<WireEdge, "id" | "kind" | "source" | "target">;

/**
 * The tree the graph lays out and draws: one edge into each node that has a parent on screen
 * (thread-structure FR-G1).
 *
 * - A node that waits on siblings (same fork parent), or builds on them without waiting, hangs
 *   under the deepest of them, or the last made of several in one row. So work reads top to
 *   bottom, and the path back to the HEAD still runs through the shared parent. `sideEdges` has
 *   the lines to the others.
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
  const rootOf = rootsOf(nodes);
  const order = new Map([...rootOf.keys()].map((id, index) => [id, index]));

  const forkParent = new Map<string, TreeEdge>();
  const waitsOn = new Map<string, TreeEdge[]>();
  for (const edge of edges) {
    if (edge.kind === "parent") {
      if (!rootOf.has(edge.source) || !rootOf.has(edge.target)) continue;
      if (!forkParent.has(edge.target)) forkParent.set(edge.target, edge);
    } else if (inOneRoot(rootOf, edge)) {
      waitsOn.set(edge.target, [...(waitsOn.get(edge.target) ?? []), edge]);
    }
  }

  const siblingWaits = (id: string): readonly TreeEdge[] => {
    const parent = forkParent.get(id)?.source;
    if (parent === undefined) return [];
    return (waitsOn.get(id) ?? []).filter((edge) => forkParent.get(edge.source)?.source === parent);
  };

  type Place = { readonly edge: TreeEdge | null; readonly depth: number };
  const placed = new Map<string, Place>();
  const walking = new Set<string>();
  const place = (id: string): Place => {
    const known = placed.get(id);
    if (known !== undefined) return known;
    walking.add(id);
    const under = (edge: TreeEdge | undefined): Place[] =>
      edge === undefined || walking.has(edge.source)
        ? []
        : [{ edge, depth: place(edge.source).depth + 1 }];
    const rank = ({ edge }: Place) => order.get(edge?.source ?? "") ?? 0;
    const [deepest] = siblingWaits(id)
      .flatMap(under)
      .toSorted((a, b) => b.depth - a.depth || rank(b) - rank(a));
    const best = deepest ?? under(forkParent.get(id))[0] ?? { edge: null, depth: 0 };
    walking.delete(id);
    placed.set(id, best);
    return best;
  };

  const tree: TreeEdge[] = [];
  for (const id of rootOf.keys()) {
    const { edge } = place(id);
    if (edge !== null) tree.push(edge);
  }
  return tree;
}

/** The links `tree` does not show: not the ones a node's path back to the HEAD runs through. */
export function sideEdges({
  nodes,
  edges,
  tree,
}: {
  nodes: Iterable<TreeNode>;
  edges: Iterable<TreeEdge>;
  tree: readonly TreeEdge[];
}): TreeEdge[] {
  const rootOf = rootsOf(nodes);
  const above = new Map(tree.map((edge) => [edge.target, edge.source]));
  const isOnPath = ({ source, target }: TreeEdge): boolean => {
    for (let at = above.get(target); at !== undefined; at = above.get(at)) {
      if (at === source) return true;
    }
    return false;
  };
  return [...edges].filter(
    (edge) => edge.kind !== "parent" && inOneRoot(rootOf, edge) && !isOnPath(edge),
  );
}

const rootsOf = (nodes: Iterable<TreeNode>): ReadonlyMap<string, string> =>
  new Map([...nodes].map((node) => [node.id, node.rootId]));

/** Both ends are shown, in one tree. */
function inOneRoot(rootOf: ReadonlyMap<string, string>, edge: TreeEdge): boolean {
  const root = rootOf.get(edge.source);
  return root !== undefined && root === rootOf.get(edge.target);
}
