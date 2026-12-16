import { useMemo } from "react";
import { z } from "zod";
import type { ToolResultMessage, TranscriptRow } from "./transcript-model";

/**
 * The `details` superpowers stores on `plan_multi` and `review_multi` results: the run id. A
 * follow-up (`plan_followup`, `review_followup`) also names the member `key`; it goes to the
 * same run, so it never anchors a card of its own.
 */
const RunDetailsSchema = z.object({ run: z.string().min(1), key: z.string().optional() });

/** Where a background run's card draws: the tool call that started it and that call's row. */
export type RunAnchor = { readonly row: number; readonly toolCallId: string };

/** The run a tool result started, or undefined for any other result (a follow-up included). */
export function startedRun(result: ToolResultMessage | undefined): string | undefined {
  const details = RunDetailsSchema.safeParse(result?.details);
  return details.success && details.data.key === undefined ? details.data.run : undefined;
}

/** Each run a call in `rows` started, by run id; the first call wins. */
export function runAnchors(rows: readonly TranscriptRow[]): ReadonlyMap<string, RunAnchor> {
  const anchors = new Map<string, RunAnchor>();
  rows.forEach((row, index) => {
    if (row.kind !== "assistant") return;
    for (const [toolCallId, result] of row.results) {
      const run = startedRun(result);
      if (run !== undefined && !anchors.has(run)) anchors.set(run, { row: index, toolCallId });
    }
  });
  return anchors;
}

/**
 * `runAnchors(rows)`, as the same map until a run is added or moves: rows change on every streamed
 * token, and each new map would re-render every call's run slot.
 */
export function useRunAnchors(rows: readonly TranscriptRow[]): ReadonlyMap<string, RunAnchor> {
  const signature = useMemo(() => JSON.stringify([...runAnchors(rows)]), [rows]);
  return useMemo(() => new Map(AnchorEntriesSchema.parse(JSON.parse(signature))), [signature]);
}

const AnchorEntriesSchema = z.array(
  z.tuple([z.string(), z.object({ row: z.number(), toolCallId: z.string() })]),
);
