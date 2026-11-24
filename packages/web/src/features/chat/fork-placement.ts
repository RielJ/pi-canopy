import type { ForkGroupView } from "@pi-canopy/shared/api/views";
import type { TranscriptRow } from "./transcript-model";

export type GroupPlacement = {
  /** Groups to draw under the row with this key, in creation order. */
  readonly byRow: ReadonlyMap<string, readonly ForkGroupView[]>;
  /** Groups anchored before the loaded window; drawn above the first row. */
  readonly before: readonly ForkGroupView[];
};

export const NO_PLACEMENT: GroupPlacement = { byRow: new Map(), before: [] };

/** Entry rows are keyed by their numeric entry id; other rows (live, queued, gap…) are not. */
function entryIdOf(row: TranscriptRow): number | undefined {
  if (row.kind === "live" || row.kind === "queued" || row.kind === "failure") return undefined;
  const id = Number(row.key);
  return Number.isInteger(id) ? id : undefined;
}

/**
 * Where each fork group card goes (FR-8): under the row of its anchor entry. An anchor with no row
 * of its own (a tool result joins its assistant row) goes under the last entry row before it. An
 * anchor older than every loaded row, or not an entry id, goes above the first row.
 */
export function placeGroups(
  rows: readonly TranscriptRow[],
  groups: readonly ForkGroupView[],
): GroupPlacement {
  if (groups.length === 0) return NO_PLACEMENT;
  const entryRows = rows.flatMap((row) => {
    const id = entryIdOf(row);
    return id === undefined ? [] : [{ id, key: row.key }];
  });
  const byRow = new Map<string, ForkGroupView[]>();
  const before: ForkGroupView[] = [];
  for (const group of groups) {
    const anchor = Number(group.anchorEntryId);
    const host = Number.isInteger(anchor)
      ? entryRows.findLast((row) => row.id <= anchor)
      : undefined;
    if (host === undefined) {
      before.push(group);
      continue;
    }
    const list = byRow.get(host.key);
    if (list === undefined) byRow.set(host.key, [group]);
    else list.push(group);
  }
  return { byRow, before };
}
