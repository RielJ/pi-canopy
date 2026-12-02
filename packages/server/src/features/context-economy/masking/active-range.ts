/**
 * The entries pi-durable builds a request from (its active range), from the conversation's
 * fork-aware history: after a compaction, its marker first and then the entries from its first kept
 * one (`head`); before any compaction, all of them. Used by the live trigger and the replay, so both
 * plan over the same entries.
 */
import { CompactionEntry } from "@earendil-works/pi-durable";
import type { MaskEntry } from "./plan-mask";

/** `before` is oldest first. */
export function activeRange<T extends Pick<MaskEntry, "id" | "kind" | "head">>(
  before: readonly T[],
): T[] {
  const marker = before.findLast((entry) => entry.kind === CompactionEntry.kind);
  if (marker?.head === undefined) return [...before];
  const head = marker.head;
  return [
    marker,
    ...before.filter((entry) => entry.kind !== CompactionEntry.kind && entry.id >= head),
  ];
}
