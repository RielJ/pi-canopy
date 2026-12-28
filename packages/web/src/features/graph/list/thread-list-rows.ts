import type { TreeEdge, TreeNode } from "@pi-canopy/shared/tree/tree";
import { NONE_STARTED, type StartedBy } from "@/features/threads/started-by";
import { keptThreadIds, matchesFilter, type ThreadFilter } from "../filter/filter";
import { type TreeEdge as Link, treeEdges } from "../layout/tree";

/** One row of the list view (W8, §8): a thread, its depth in the tree, and what it waits on. */
export type ThreadListRow = {
  readonly node: TreeNode;
  readonly depth: number;
  /** Titles of the threads this one depends on (dependency edges into it), in edge order. */
  readonly waitsOn: readonly string[];
  /** False for an ancestor kept only to place a matching thread in the tree. */
  readonly matched: boolean;
};

/**
 * The list view's rows: every thread that matches the filter, plus each ancestor that places one
 * in the tree, depth first in store order (heads first), in the graph's shape (`treeEdges`). With
 * no filter, that is every thread. A session another one started is under its starter. A thread
 * whose parent is not in the graph starts its own tree.
 */
export function threadListRows(
  nodes: ReadonlyMap<string, TreeNode>,
  edges: Iterable<TreeEdge>,
  filter: ThreadFilter,
  started: StartedBy = NONE_STARTED,
): ThreadListRow[] {
  const links = [...edges];
  // As on the canvas, "Hide settled" takes threads out before the tree is made.
  const kept = keptThreadIds(nodes, filter);
  const placed = [...nodes.values()].filter((node) => kept?.has(node.id) ?? true);
  const parents = placed.flatMap((node): Link[] => {
    const source = node.parentId ?? started.get(node.id);
    if (source === undefined) return [];
    return [{ id: `parent:${node.id}`, kind: "parent", source, target: node.id }];
  });
  const above = new Map(
    treeEdges({
      nodes: placed,
      edges: [...parents, ...links.filter((edge) => edge.kind !== "parent")],
    }).map((edge) => [edge.target, edge.source]),
  );
  const parentOf = (node: TreeNode): TreeNode | undefined => nodes.get(above.get(node.id) ?? "");
  const matched = new Set<string>();
  const shown = new Set<string>();
  for (const node of nodes.values()) {
    if (!matchesFilter(node, filter)) continue;
    matched.add(node.id);
    let current: TreeNode | undefined = node;
    while (current !== undefined && !shown.has(current.id)) {
      shown.add(current.id);
      current = parentOf(current);
    }
  }

  const children = new Map<string, TreeNode[]>();
  const tops: TreeNode[] = [];
  for (const node of nodes.values()) {
    if (!shown.has(node.id)) continue;
    const parent = parentOf(node);
    if (parent === undefined) tops.push(node);
    else children.set(parent.id, [...(children.get(parent.id) ?? []), node]);
  }

  const waitsOn = new Map<string, string[]>();
  for (const edge of links) {
    if (edge.kind !== "dependency") continue;
    const title = nodes.get(edge.source)?.title;
    if (title !== undefined) waitsOn.set(edge.target, [...(waitsOn.get(edge.target) ?? []), title]);
  }

  const rows: ThreadListRow[] = [];
  // Iterative depth-first walk: a 500-deep chain must not overflow the stack.
  const stack = tops.toReversed().map((node) => ({ node, depth: 0 }));
  const seen = new Set<string>();
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    if (seen.has(item.node.id)) continue;
    seen.add(item.node.id);
    rows.push({
      node: item.node,
      depth: item.depth,
      waitsOn: waitsOn.get(item.node.id) ?? [],
      matched: matched.has(item.node.id),
    });
    const kids = children.get(item.node.id) ?? [];
    for (const child of kids.toReversed()) stack.push({ node: child, depth: item.depth + 1 });
  }
  return rows;
}
