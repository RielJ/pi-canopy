import type { FeatureView } from "@pi-canopy/shared/grow/grow";
import type { TreeSummary } from "@pi-canopy/shared/tree/tree";

/** What the put-away rule reads from a tree. */
type PutAwayFields = {
  readonly tree: Pick<TreeSummary["tree"], "archived">;
  readonly feature?: Pick<FeatureView, "mergeState">;
  readonly closed?: object;
};

/** The graph filter's "Show finished sessions" switch. */
export type PutAwayOptions = { readonly showMerged?: boolean };

const DEFAULTS: PutAwayOptions = {};

/**
 * Archived, merged and closed trees are put away: none is an entry in the root picker or a tree on
 * All roots. "Show finished sessions" brings the merged and closed ones back.
 */
function isPutAway(root: PutAwayFields, { showMerged = false }: PutAwayOptions): boolean {
  if (root.tree.archived) return true;
  return !showMerged && (root.closed !== undefined || root.feature?.mergeState === "merged");
}

/** The root picker's entries. */
export function pickerRoots<T extends PutAwayFields>(
  roots: readonly T[] | undefined,
  options: PutAwayOptions = DEFAULTS,
): T[] | undefined {
  return roots?.filter((root) => !isPutAway(root, options));
}

/**
 * The roots whose threads the graph leaves out. The open root is never one of them, so an
 * archived, merged or closed tree's own link still shows it.
 */
export function hiddenRootIds(
  roots: readonly (PutAwayFields & Pick<TreeSummary, "id">)[] | undefined,
  openRootId: string | undefined,
  options: PutAwayOptions = DEFAULTS,
): Set<string> {
  return new Set(
    (roots ?? [])
      .filter((root) => isPutAway(root, options) && root.id !== openRootId)
      .map((root) => root.id),
  );
}
