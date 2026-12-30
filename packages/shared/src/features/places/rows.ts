/** The row of each node in a tree. Never stored: every view calculates it with `rowsOf`. */

/** One node and what it sits below. Ids that are not in the list are ignored. */
export type PlacedNode = {
  readonly id: string;
  /** Its lead; null for the HEAD. */
  readonly parentId: string | null;
  /** The node with the same lead that it comes after; null when its line goes to the lead. */
  readonly afterId: string | null;
  /** The other nodes it waited for before it started. Not what it asked for while running. */
  readonly waitsFor: readonly string[];
};

/** The nodes that must be in a higher row. */
export const nodesAbove = ({ parentId, afterId, waitsFor }: PlacedNode): string[] =>
  [parentId, afterId, ...waitsFor].filter((id) => id !== null);

/**
 * `1 + max(row of lead, row of after, rows of waits)`; the HEAD is row 0. A lead's own nodes do
 * not push down the work after that lead. `findStuck` refuses an edit that puts rows in a loop;
 * in bad data, a node already on the current walk is skipped.
 */
export function rowsOf(nodes: readonly PlacedNode[]): Map<string, number> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const rows = new Map<string, number>();
  const walking = new Set<string>();
  const rowOf = (node: PlacedNode): number => {
    const known = rows.get(node.id);
    if (known !== undefined) return known;
    walking.add(node.id);
    let row = 0;
    for (const id of nodesAbove(node)) {
      const above = byId.get(id);
      if (above !== undefined && !walking.has(id)) row = Math.max(row, rowOf(above) + 1);
    }
    walking.delete(node.id);
    rows.set(node.id, row);
    return row;
  };
  for (const node of nodes) rowOf(node);
  return rows;
}
