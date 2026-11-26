/**
 * FR-30a activity grouping: a render-time pass over the transcript's rows. Two or more calls in a
 * row that only look around (reads, searches, listings), with no assistant text between them,
 * become one "Explored …" `activity` item that holds the original rows. Edits, writes, commands
 * and other tools stay one line each: they are the work the reader wants to see. Rows keep their
 * keys, so outline and plan anchors, fork card placement and `reconcileRows` work on rows as
 * before. Pure; no React.
 */
import { turnWork, type TurnWork } from "./turn-work";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import { shellCommand, summarizeArguments } from "../content/tool-block";
import { isAskUserToolName } from "@pi-canopy/shared/threads/ask-user";
import { outsideReadRequest } from "../outside-read/outside-read";
import type { ToolCallPart, TranscriptRow } from "./transcript-model";

export type AssistantRowItem = Extract<TranscriptRow, { kind: "assistant" }>;

/** Exploring calls in a row that collapse into one activity item. */
export const MIN_ACTIVITY_CALLS = 2;

/** Tools that only look around: they fold into an "Explored …" line. */
const EXPLORE_TOOLS: ReadonlySet<string> = new Set(["read", "grep", "find", "glob", "ls"]);

export type ListItem =
  | {
      readonly kind: "row";
      readonly key: string;
      readonly row: TranscriptRow;
      /** The row's index in the transcript's rows. */
      readonly rowIndex: number;
      /** A reply that only calls tools: drawn as tight tool lines, not a spaced reply. */
      readonly compact: boolean;
      /** The last reply of its turn: it carries the turn's usage line. */
      readonly turnEnd: boolean;
      /** On a turn's answer, when the turn called tools: the "Worked for" line above it. */
      readonly work?: TurnWork;
    }
  | {
      readonly kind: "activity";
      /** The first row's key: stays the same while later calls join the group. */
      readonly key: string;
      readonly rows: readonly AssistantRowItem[];
      readonly calls: readonly ToolCallPart[];
      /** The first row's index in the transcript's rows. */
      readonly rowIndex: number;
      /** Tool calls so far in the run in flight; set on the run's last activity item only. */
      readonly runningCount?: number;
      /** The group's last reply ends its turn: the group carries the turn's usage line. */
      readonly turnEnd: boolean;
    };

export type ActivityItem = Extract<ListItem, { kind: "activity" }>;

export type GroupedRows = {
  readonly items: readonly ListItem[];
  /** For each row index, the index of the item that holds it. */
  readonly itemOfRow: readonly number[];
};

function toolCalls(row: AssistantRowItem): ToolCallPart[] {
  return row.message.content.filter((part) => part.type === "toolCall");
}

/**
 * True for a reply that only calls tools: no text, no plan call (its plan card stays visible), no
 * `ask_user` call (its question stays visible), no outside-read request (its approval card stays
 * visible), no failed or stopped request (its error line stays visible) and no fork card under it.
 */
export function isActivityRow(row: TranscriptRow, hasCard: (key: string) => boolean): boolean {
  if (row.kind !== "assistant" || hasCard(row.key)) return false;
  const { content, stopReason } = row.message;
  if (stopReason === "error" || stopReason === "aborted") return false;
  let calls = 0;
  for (const part of content) {
    if (part.type === "text" && part.text.trim() !== "") return false;
    if (part.type === "toolCall") {
      if (part.name === PROPOSE_THREADS_TOOL_NAME || isAskUserToolName(part.name)) return false;
      if (outsideReadRequest(row.results.get(part.id)) !== undefined) return false;
      calls += 1;
    }
  }
  return calls > 0;
}

/** A tool-only reply whose every call only looks around: it can join an "Explored …" group. */
function isExploreRow(row: AssistantRowItem, hasCard: (key: string) => boolean): boolean {
  return (
    isActivityRow(row, hasCard) && toolCalls(row).every((call) => EXPLORE_TOOLS.has(call.name))
  );
}

/** Tool calls in the run in flight: in replies after the last user input, before the live row. */
function runningCountOf(
  rows: readonly TranscriptRow[],
): { count: number; from: number } | undefined {
  const live = rows.findIndex((row) => row.kind === "live");
  if (live === -1) return undefined;
  let from = live;
  let count = 0;
  while (from > 0) {
    const row = rows[from - 1];
    if (row === undefined || row.kind === "user" || row.kind === "synthesis") break;
    if (row.kind === "assistant") count += toolCalls(row).length;
    from -= 1;
  }
  return { count, from };
}

/**
 * Keys of the replies that end a turn: no later reply, and no run in flight, before the next user
 * input or synthesis. A turn's usage line shows on that reply only.
 */
export function turnEndKeys(rows: readonly TranscriptRow[]): ReadonlySet<string> {
  const ends = new Set<string>();
  let laterInTurn = false;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row === undefined) continue;
    if (row.kind === "user" || row.kind === "synthesis") laterInTurn = false;
    else if (row.kind === "live") laterInTurn = true;
    else if (row.kind === "assistant") {
      if (!laterInTurn) ends.add(row.key);
      laterInTurn = true;
    }
  }
  return ends;
}

/**
 * Groups runs of tool-only replies. `hasCard` names rows with a fork card under them; such a row
 * is never grouped, so a card is never hidden in a collapsed group.
 */
export function groupActivity(
  rows: readonly TranscriptRow[],
  hasCard: (key: string) => boolean = () => false,
): GroupedRows {
  const items: ListItem[] = [];
  const itemOfRow: number[] = [];
  const ends = turnEndKeys(rows);
  const work = turnWork(rows, ends);
  let index = 0;
  while (index < rows.length) {
    const run: AssistantRowItem[] = [];
    const calls: ToolCallPart[] = [];
    for (let next = index; next < rows.length; next += 1) {
      const row = rows[next];
      if (row === undefined || row.kind !== "assistant" || !isExploreRow(row, hasCard)) break;
      run.push(row);
      calls.push(...toolCalls(row));
    }
    const first = run[0];
    if (first !== undefined && calls.length >= MIN_ACTIVITY_CALLS) {
      for (const _ of run) itemOfRow.push(items.length);
      const last = run.at(-1);
      items.push({
        kind: "activity",
        key: first.key,
        rows: run,
        calls,
        rowIndex: index,
        turnEnd: last !== undefined && ends.has(last.key),
      });
      index += run.length;
      continue;
    }
    const row = rows[index];
    if (row !== undefined) {
      itemOfRow.push(items.length);
      items.push({
        kind: "row",
        key: row.key,
        row,
        rowIndex: index,
        compact: isActivityRow(row, hasCard),
        turnEnd: ends.has(row.key),
        work: work.get(row.key),
      });
    }
    index += 1;
  }

  const running = runningCountOf(rows);
  if (running !== undefined) {
    const last = items.findLastIndex(
      (item) => item.kind === "activity" && item.rowIndex >= running.from,
    );
    const item = items[last];
    if (item?.kind === "activity") items[last] = { ...item, runningCount: running.count };
  }
  return { items, itemOfRow };
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * What an exploring run looked at: "Explored 3 files, 2 searches". Files count distinct paths, so
 * reading one file in three slices is one file.
 */
export function activityCounts(calls: readonly ToolCallPart[]): string {
  const files = new Set<string>();
  let searches = 0;
  let listings = 0;
  let other = 0;
  for (const call of calls) {
    if (call.name === "read") files.add(callTarget(call));
    else if (call.name === "ls") listings += 1;
    else if (EXPLORE_TOOLS.has(call.name)) searches += 1;
    else other += 1;
  }
  const parts = [
    files.size > 0 ? plural(files.size, "file", "files") : "",
    searches > 0 ? plural(searches, "search", "searches") : "",
    listings > 0 ? plural(listings, "folder", "folders") : "",
    other > 0 ? plural(other, "other call", "other calls") : "",
  ].filter((part) => part !== "");
  return `Explored ${parts.join(", ")}`;
}

/** What a call acts on, on one line: a command line, a path, a pattern. */
export function callTarget(call: ToolCallPart): string {
  const command = shellCommand(call);
  if (command !== undefined) return command.replaceAll(/\s+/g, " ").trim();
  return summarizeArguments(call.arguments);
}

/** The first two targets and `+N` for the rest: "src/a.ts, src/b.ts +2". */
export function activityTargets(calls: readonly ToolCallPart[]): string {
  const shown = calls
    .map(callTarget)
    .filter((target) => target !== "")
    .slice(0, 2);
  const rest = calls.length - shown.length;
  return [shown.join(", "), rest > 0 ? `+${rest}` : ""].filter((part) => part !== "").join(" ");
}

/** "9 tool calls". */
export function formatCallCount(count: number): string {
  return `${count} tool ${count === 1 ? "call" : "calls"}`;
}
