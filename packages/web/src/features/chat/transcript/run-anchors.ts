import { useMemo } from "react";
import type { ToolCallView } from "@pi-canopy/shared/contract/transcript/transcript-parts";
import { z } from "zod";
import type { TranscriptRow } from "./transcript-model";

/** Where a background run's card draws: the tool call that started it and that call's row. */
export type RunAnchor = { readonly row: number; readonly toolCallId: string };

/**
 * The background run a tool call started, or undefined for any other call. The contract's
 * `ToolCallView` does not carry the run id that pi kept in the result's `details`, so no call
 * anchors a run card until the contract names it (contract gap, see the CP3a-1 report).
 */
export function startedRun(_call: ToolCallView): string | undefined {
  return undefined;
}

/** Each run a call in `rows` started, by run id; the first call wins. */
export function runAnchors(rows: readonly TranscriptRow[]): ReadonlyMap<string, RunAnchor> {
  const anchors = new Map<string, RunAnchor>();
  rows.forEach((row, index) => {
    if (row.kind !== "assistant") return;
    for (const part of row.parts) {
      if (part.type !== "toolCall") continue;
      const run = startedRun(part);
      if (run !== undefined && !anchors.has(run))
        anchors.set(run, { row: index, toolCallId: part.id });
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
