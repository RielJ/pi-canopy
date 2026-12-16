import type { ForkGroupView } from "@pi-canopy/shared/contract/cards/fork-group";
import type { TranscriptRow } from "./transcript-model";

export type GroupPlacement = {
  /** Groups to draw under the row with this key, in creation order. */
  readonly byRow: ReadonlyMap<string, readonly ForkGroupView[]>;
  /** Groups whose anchor row is not loaded; drawn above the first row. */
  readonly before: readonly ForkGroupView[];
  /** Open groups, still taking Complete, Drop or Add branch; drawn under the last row. */
  readonly open: readonly ForkGroupView[];
};

export const NO_PLACEMENT: GroupPlacement = { byRow: new Map(), before: [], open: [] };

/**
 * Where each fork group card goes (FR-8). An open group goes under the last row, where the reader
 * acts on it without scrolling up; the parent can keep talking while its branches run. A settled
 * group goes under the row whose key is its `anchorKey`. An anchor with no loaded row (older than
 * the window) goes above the first row.
 */
export function placeGroups(
  rows: readonly TranscriptRow[],
  groups: readonly ForkGroupView[],
): GroupPlacement {
  if (groups.length === 0) return NO_PLACEMENT;
  const keys = new Set(rows.map((row) => row.key));
  const byRow = new Map<string, ForkGroupView[]>();
  const before: ForkGroupView[] = [];
  const open: ForkGroupView[] = [];
  for (const group of groups) {
    if (group.state === "open") {
      open.push(group);
      continue;
    }
    if (!keys.has(group.anchorKey)) {
      before.push(group);
      continue;
    }
    const list = byRow.get(group.anchorKey);
    if (list === undefined) byRow.set(group.anchorKey, [group]);
    else list.push(group);
  }
  return { byRow, before, open };
}
