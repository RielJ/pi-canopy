import type { AnsweredNeedsYouItem } from "@pi-canopy/shared/needs-you/needs-you";
import type { TranscriptRow } from "../transcript/transcript-model";

const NO_ANSWERED: ReadonlyMap<string, readonly AnsweredNeedsYouItem[]> = new Map();

/**
 * Where each answered ask goes in the chat (NY-4): under the last row from before it was asked, by
 * that row's key. One asked before the oldest loaded row shows once the user loads that far back;
 * with the whole history loaded it goes under the first row.
 */
export function placeAnswered(
  rows: readonly TranscriptRow[],
  answered: readonly AnsweredNeedsYouItem[],
): ReadonlyMap<string, readonly AnsweredNeedsYouItem[]> {
  const timed = rows.flatMap((row) => ("at" in row ? [{ key: row.key, at: row.at }] : []));
  const [first] = timed;
  if (first === undefined || answered.length === 0) return NO_ANSWERED;
  const isWhole = rows[0]?.kind !== "earlier";
  const byRow = new Map<string, AnsweredNeedsYouItem[]>();
  for (const item of answered) {
    const row = timed.findLast(({ at }) => at <= item.askedAt) ?? (isWhole ? first : undefined);
    if (row === undefined) continue;
    const list = byRow.get(row.key);
    if (list === undefined) byRow.set(row.key, [item]);
    else list.push(item);
  }
  return byRow;
}
