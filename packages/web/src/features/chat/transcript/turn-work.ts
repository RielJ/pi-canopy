import { diffStat } from "../content/tool-summary";
import type { TranscriptRow } from "./transcript-model";

/** What a turn did before its answer: shown as one divider line above the answer. */
export type TurnWork = {
  /** From the user's message to the start of the answer; undefined when a timestamp is missing. */
  readonly ms: number | undefined;
  readonly calls: number;
  /** Files an edit or write changed, by path. */
  readonly files: number;
  readonly added: number;
  readonly removed: number;
};

type Tally = {
  start: number | undefined;
  calls: number;
  files: Set<string>;
  added: number;
  removed: number;
};

function freshTally(start: number | undefined): Tally {
  return { start, calls: 0, files: new Set(), added: 0, removed: 0 };
}

function hasText(row: Extract<TranscriptRow, { kind: "assistant" }>): boolean {
  return row.message.content.some((part) => part.type === "text" && part.text.trim() !== "");
}

function count(tally: Tally, row: Extract<TranscriptRow, { kind: "assistant" }>): void {
  for (const part of row.message.content) {
    if (part.type !== "toolCall") continue;
    tally.calls += 1;
    const stat = diffStat(part, row.results.get(part.id));
    const path = part.arguments["path"];
    if (stat === undefined) continue;
    if (typeof path === "string") tally.files.add(path);
    tally.added += stat.added;
    tally.removed += stat.removed;
  }
}

/**
 * The work of each finished turn that called tools, keyed by its answer: the turn's last reply,
 * when that reply has text. `ends` is the set of turn-ending reply keys (`turnEndKeys`).
 */
export function turnWork(
  rows: readonly TranscriptRow[],
  ends: ReadonlySet<string>,
): ReadonlyMap<string, TurnWork> {
  const work = new Map<string, TurnWork>();
  let tally = freshTally(undefined);
  for (const row of rows) {
    if (row.kind === "user") {
      tally = freshTally(row.message.timestamp);
      continue;
    }
    if (row.kind === "synthesis") {
      tally = freshTally(undefined);
      continue;
    }
    if (row.kind !== "assistant") continue;
    if (ends.has(row.key) && hasText(row)) {
      const { start } = tally;
      // The answer's own tool calls ran before its text was final: they count as work too.
      count(tally, row);
      if (tally.calls > 0) {
        const ms = start === undefined ? undefined : row.message.timestamp - start;
        work.set(row.key, {
          ms: ms === undefined || ms < 0 ? undefined : ms,
          calls: tally.calls,
          files: tally.files.size,
          added: tally.added,
          removed: tally.removed,
        });
      }
      continue;
    }
    count(tally, row);
  }
  return work;
}

/** "52s", "3m 05s", "1h 02m". */
export function formatWorked(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}
