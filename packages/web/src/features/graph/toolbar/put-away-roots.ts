import type { RootSummary } from "@pi-canopy/shared/api/views";

/**
 * The Improve root (FR-I2) and archived trees are put away: neither is an entry in the root
 * picker or a tree on All roots.
 */
function isPutAway(root: Pick<RootSummary, "system" | "archived">): boolean {
  return root.system === "improve" || root.archived === true;
}

/** The root picker's entries. */
export function pickerRoots<T extends Pick<RootSummary, "system" | "archived">>(
  roots: readonly T[] | undefined,
): T[] | undefined {
  return roots?.filter((root) => !isPutAway(root));
}

/**
 * The roots whose threads the graph leaves out. The open root is never one of them, so an
 * archived tree's own link still shows it.
 */
export function hiddenRootIds(
  roots: readonly Pick<RootSummary, "id" | "system" | "archived">[] | undefined,
  openRootId: string | undefined,
): Set<string> {
  return new Set(
    (roots ?? [])
      .filter((root) => isPutAway(root) && root.id !== openRootId)
      .map((root) => root.id),
  );
}
