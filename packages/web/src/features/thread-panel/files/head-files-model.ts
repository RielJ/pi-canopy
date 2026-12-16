import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";

/** One descendant of a head and the descendants under it (SP-15). */
export type NodeGroup = {
  readonly node: TreeNode;
  readonly children: readonly NodeGroup[];
};

function byTreeOrder(a: TreeNode, b: TreeNode): number {
  const diff = (a.number ?? Number.MAX_SAFE_INTEGER) - (b.number ?? Number.MAX_SAFE_INTEGER);
  return diff !== 0 ? diff : a.title.localeCompare(b.title);
}

/** Pure: the nodes under `rootId` as nested groups, each level in tree-number order. */
export function descendantGroups(nodes: Iterable<TreeNode>, rootId: string): NodeGroup[] {
  const childrenOf = new Map<string, TreeNode[]>();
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
export function buildNodesIn(groups: readonly NodeGroup[]): TreeNode[] {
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
  changed: (node: TreeNode) => boolean,
): NodeGroup[] {
  return groups.flatMap((group): NodeGroup[] => {
    const children = groupsWithChanges(group.children, changed);
    return changed(group.node) || children.length > 0 ? [{ node: group.node, children }] : [];
  });
}

/** `#5 Landing chooser`, or the title alone for a node without a number. */
export function groupLabel(node: TreeNode): string {
  return node.number === undefined ? node.title : `#${node.number} ${node.title}`;
}
