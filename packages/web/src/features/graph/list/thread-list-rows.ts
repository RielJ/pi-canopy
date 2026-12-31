import type { TreeEdge, TreeNode } from "@pi-canopy/shared/tree/tree";
import { tagAndTitle } from "@/features/threads/node-tag";
import { NONE_STARTED, type StartedBy } from "@/features/threads/started-by";
import { waitText } from "@/features/threads/wait-text";
import { tagsOf } from "../canvas/card-facts";
import { keptThreadIds, matchesFilter, type ThreadFilter } from "../filter/filter";
import { treeLines } from "../layout/tree";

/** One row of the list view (W8, §8): a thread, its depth in the tree, and what it waits on. */
export type ThreadListRow = {
  readonly node: TreeNode;
  readonly depth: number;
  /** The threads this one depends on (dependency edges into it) and why, in edge order. */
  readonly waitsOn: readonly string[];
  /** The ones of `waitsOn` that never come and keep it from starting. */
  readonly pausedOn: readonly string[];
  /** The IDs of the nodes it waits in a loop with; "" for none. */
  readonly stuckWith: string;
  /** False for an ancestor kept only to place a matching thread in the tree. */
  readonly matched: boolean;
};

/**
 * The list view's rows: every thread that matches the filter, plus each ancestor that places one
 * in the tree, depth first in store order (heads first), in the graph's shape (`treeLines`). With
 * no filter, that is every thread. A session another one started is under its starter. A thread
 * whose parent is not in the graph starts its own tree.
 */
export function threadListRows(
  nodes: ReadonlyMap<string, TreeNode>,
  edges: Iterable<TreeEdge>,
  filter: ThreadFilter,
  started: StartedBy = NONE_STARTED,
): ThreadListRow[] {
  // As on the canvas, "Hide settled" takes threads out before the tree is made.
  const kept = keptThreadIds(nodes, filter);
  const isShown = (id: string) => kept?.has(id) ?? true;
  const above = new Map(
    treeLines({ nodes: nodes.values(), isShown, started }).map((line) => [
      line.target,
      line.source,
    ]),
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

  const waitsOn = new Map<string, Map<string, string>>();
  for (const edge of edges) {
    if (edge.kind !== "dependency") continue;
    const source = nodes.get(edge.source);
    if (source === undefined) continue;
    const need = waitText(edge);
    const text = `${tagAndTitle(source)}${need === undefined ? "" : ` (${need})`}`;
    waitsOn.set(edge.target, (waitsOn.get(edge.target) ?? new Map()).set(source.id, text));
  }

  const rows: ThreadListRow[] = [];
  // Iterative depth-first walk: a 500-deep chain must not overflow the stack.
  const stack = tops.toReversed().map((node) => ({ node, depth: 0 }));
  const seen = new Set<string>();
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    if (seen.has(item.node.id)) continue;
    seen.add(item.node.id);
    const waits = waitsOn.get(item.node.id);
    rows.push({
      node: item.node,
      depth: item.depth,
      waitsOn: [...(waits?.values() ?? [])],
      pausedOn: (item.node.pausedBy ?? []).flatMap((id) => waits?.get(id) ?? []),
      stuckWith: tagsOf({ nodes }, item.node.stuckWith ?? []),
      matched: matched.has(item.node.id),
    });
    const kids = children.get(item.node.id) ?? [];
    for (const child of kids.toReversed()) stack.push({ node: child, depth: item.depth + 1 });
  }
  return rows;
}
