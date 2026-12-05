import type { GraphNode } from "@pi-canopy/shared/api/views";

/** One descendant of a head and the descendants under it (SP-15). */
export type NodeGroup = {
  readonly node: GraphNode;
  readonly children: readonly NodeGroup[];
};

function byTreeOrder(a: GraphNode, b: GraphNode): number {
  const diff = (a.number ?? Number.MAX_SAFE_INTEGER) - (b.number ?? Number.MAX_SAFE_INTEGER);
  return diff !== 0 ? diff : a.title.localeCompare(b.title);
}

/** Pure: the nodes under `rootId` as nested groups, each level in tree-number order. */
export function descendantGroups(nodes: Iterable<GraphNode>, rootId: string): NodeGroup[] {
  const childrenOf = new Map<string, GraphNode[]>();
  for (const node of nodes) {
    if (node.parentId === null || node.id === rootId) continue;
    const siblings = childrenOf.get(node.parentId) ?? [];
    siblings.push(node);
    childrenOf.set(node.parentId, siblings);
  }
  // `seen` guards against a parent cycle in bad data, which would otherwise recurse forever.
  const seen = new Set<string>([rootId]);
  const groupsOf = (parentId: string): NodeGroup[] =>
    (childrenOf.get(parentId) ?? [])
      .filter((node) => !seen.has(node.id) && seen.add(node.id))
      .sort(byTreeOrder)
      .map((node) => ({ node, children: groupsOf(node.id) }));
  return groupsOf(rootId);
}

/** Pure: every build node in the groups, for fetching their diffs. */
export function buildNodesIn(groups: readonly NodeGroup[]): GraphNode[] {
  return groups.flatMap((group) => [
    ...(group.node.mode === "build" ? [group.node] : []),
    ...buildNodesIn(group.children),
  ]);
}

/**
 * Pure: the groups that have changes, theirs or a descendant's (SP-15 leaves the rest out).
 * `changed` says whether a node's own diff has files.
 */
export function groupsWithChanges(
  groups: readonly NodeGroup[],
  changed: (node: GraphNode) => boolean,
): NodeGroup[] {
  return groups.flatMap((group): NodeGroup[] => {
    const children = groupsWithChanges(group.children, changed);
    return changed(group.node) || children.length > 0 ? [{ node: group.node, children }] : [];
  });
}

/** `#5 Landing chooser`, or the title alone for a node without a number. */
export function groupLabel(node: GraphNode): string {
  return node.number === undefined ? node.title : `#${node.number} ${node.title}`;
}
