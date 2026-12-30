/**
 * The sibling each node is drawn under, from its links: the rule of the graph's `treeEdges`, for
 * data that stores no place. Both must agree (`web/src/features/graph/layout/__tests__`).
 */

export type LinkedNode = {
  readonly id: string;
  /** Its lead; null for the HEAD. */
  readonly parentId: string | null;
  readonly number: number;
  /** Every node it waits for or builds on. */
  readonly links: readonly string[];
};

type Place = { readonly afterId: string | null; readonly depth: number };

/**
 * The deepest sibling each node links to, or the last made of several in one row. Null when it
 * links to none, so its line goes to the lead. In a loop of links, a node already on the current
 * walk is skipped.
 */
export function drawnAfter(nodes: readonly LinkedNode[]): Map<string, string | null> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const placed = new Map<string, Place>();
  const walking = new Set<string>();

  const place = (node: LinkedNode): Place => {
    const known = placed.get(node.id);
    if (known !== undefined) return known;
    walking.add(node.id);
    const depthBelow = (above: LinkedNode) => place(above).depth + 1;
    const [deepest] = node.links
      .flatMap((id) => byId.get(id) ?? [])
      .filter(({ id, parentId }) => parentId === node.parentId && !walking.has(id))
      .map((sibling) => ({ sibling, depth: depthBelow(sibling) }))
      .toSorted((a, b) => b.depth - a.depth || b.sibling.number - a.sibling.number);
    const lead = node.parentId === null ? undefined : byId.get(node.parentId);
    const leadDepth = lead === undefined || walking.has(lead.id) ? 0 : depthBelow(lead);
    const best = { afterId: deepest?.sibling.id ?? null, depth: deepest?.depth ?? leadDepth };
    walking.delete(node.id);
    placed.set(node.id, best);
    return best;
  };

  return new Map(nodes.map((node) => [node.id, place(node).afterId]));
}
