import type { TreeNode as WireNode } from "@pi-canopy/shared/tree/tree";
import { NONE_STARTED, type StartedBy } from "@/features/threads/started-by";

export type PlacedNode = Pick<WireNode, "id" | "parentId" | "afterId">;

/** A drawn line, from the node above. */
export type TreeLine = { readonly id: string; readonly source: string; readonly target: string };

/**
 * The tree the graph draws and the lists nest by: one line into each shown node that has a shown
 * node above it. The stored place decides: a node is below the one it comes after, else below its
 * lead. Waits never move a line.
 *
 * A session that another one started is below its starter. When the node above is not shown, the
 * line comes from the nearest shown one further up. `nodes` holds the hidden ones too, so that way
 * up is known. Bad data can hold a loop; a node never goes below itself, so this is always a forest.
 */
export function treeLines({
  nodes,
  isShown = () => true,
  started = NONE_STARTED,
}: {
  nodes: Iterable<PlacedNode>;
  isShown?: (id: string) => boolean;
  started?: StartedBy;
}): TreeLine[] {
  const all = [...nodes];
  const known = new Set(all.map(({ id }) => id));
  /** The node right above each one, shown or not. Never holds a loop. */
  const above = new Map<string, string>();
  const isAtOrBelow = (id: string, other: string): boolean => {
    for (let at: string | undefined = id; at !== undefined; at = above.get(at)) {
      if (at === other) return true;
    }
    return false;
  };
  for (const { id, afterId, parentId } of all) {
    const source = [afterId, parentId, started.get(id)].find(
      (candidate) => candidate != null && known.has(candidate) && !isAtOrBelow(candidate, id),
    );
    if (source != null) above.set(id, source);
  }

  return all.flatMap(({ id }) => {
    if (!isShown(id)) return [];
    let source = above.get(id);
    while (source !== undefined && !isShown(source)) source = above.get(source);
    return source === undefined ? [] : [{ id: `line:${source}:${id}`, source, target: id }];
  });
}
