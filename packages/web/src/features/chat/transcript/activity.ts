/**
 * FR-30a activity grouping: a render-time pass over the transcript's rows. Two or more calls in a
 * row that only look around (reads, searches, listings, and shell commands that only read, such as
 * `sed -n` or `git log`), with no assistant text between them, become one "Explored …" `activity`
 * item that holds the original rows. Edits, writes, other commands and other tools stay one line
 * each: they are the work the reader wants to see. Rows keep their
 * keys, so outline and plan anchors, fork card placement and `reconcileRows` work on rows as
 * before. Pure; no React.
 */
import { turnWork, type TurnWork } from "./turn-work";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import { shellCommand, summarizeArguments } from "../content/tool-block";
import { commandLabel, isReadOnlyCommand } from "../content/shell-read";
import { isAskUserToolName } from "@pi-canopy/shared/threads/ask-user";
import { isNodeMessageTool } from "../node-messages/node-message";
import { outsideReadRequest } from "../outside-read/outside-read";
import type { ToolCallPart, ToolResultMessage, TranscriptRow } from "./transcript-model";
import type { RailEnds } from "./step";
import { startedRun } from "./run-anchors";

/**
 * How a row sits on its turn's rail. `steps`: every part is a step on the rail. `answer`: the
 * turn's answer; the parts before its text (thinking, calls) are the rail's last steps, and the
 * text sits under the rail at full width.
 */
export type RowRail = RailEnds & { readonly mode: "steps" | "answer" };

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
      /** Set when the row has steps on its turn's rail. */
      readonly rail?: RowRail;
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
      readonly rail: RailEnds;
    };

export type ActivityItem = Extract<ListItem, { kind: "activity" }>;

export type GroupedRows = {
  readonly items: readonly ListItem[];
  /** For each row index, the index of the item that holds it. */
  readonly itemOfRow: readonly number[];
  /** The first row index of the run in flight; undefined when no run is active. */
  readonly runFrom?: number;
};

function toolCalls(row: AssistantRowItem): ToolCallPart[] {
  return row.message.content.filter((part) => part.type === "toolCall");
}

/**
 * True for a reply that only calls tools: no text, no plan call (its plan card stays visible), no
 * `ask_user` call (its question stays visible), no `ask`/`send`/`reply` (C5b: its message line
 * stays visible), no outside-read request (its approval card stays
 * visible), no call that started a background run (its run card stays visible), no failed or stopped request (its error line stays visible) and no fork card under it.
 */
export function isActivityRow(row: TranscriptRow, hasCard: (key: string) => boolean): boolean {
  if (row.kind !== "assistant" || hasCard(row.key)) return false;
  const { content, stopReason } = row.message;
  if (stopReason === "error" || stopReason === "aborted") return false;
  let calls = 0;
  for (const part of content) {
    if (part.type === "text" && part.text.trim() !== "") return false;
    if (part.type === "toolCall") {
      if (
        part.name === PROPOSE_THREADS_TOOL_NAME ||
        isAskUserToolName(part.name) ||
        isNodeMessageTool(part.name)
      ) {
        return false;
      }
      if (outsideReadRequest(row.results.get(part.id)) !== undefined) return false;
      // A background run's card stays visible.
      if (startedRun(row.results.get(part.id)) !== undefined) return false;
      calls += 1;
    }
  }
  return calls > 0;
}

/** A shell call whose command only reads (`cat`, `rg`, `git log`). */
function isShellRead(call: ToolCallPart): boolean {
  const command = shellCommand(call);
  return command !== undefined && isReadOnlyCommand(command);
}

/**
 * A call that only looks around. A tool error (not a non-zero exit, which `grep` uses for "no
 * match") keeps the call on its own line, where its error shows.
 */
function isExploreCall(call: ToolCallPart, result: ToolResultMessage | undefined): boolean {
  if (result?.isError === true) return false;
  return EXPLORE_TOOLS.has(call.name) || isShellRead(call);
}

/** A tool-only reply whose every call only looks around: it can join an "Explored …" group. */
function isExploreRow(row: AssistantRowItem, hasCard: (key: string) => boolean): boolean {
  return (
    isActivityRow(row, hasCard) &&
    toolCalls(row).every((call) => isExploreCall(call, row.results.get(call.id)))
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
        rail: { start: true, end: true },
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

  placeRails(items, hasCard);
  const runFrom = markRunning(items, rows);
  return runFrom === undefined ? { items, itemOfRow } : { items, itemOfRow, runFrom };
}

/**
 * Puts the run's call count on the run in flight's last activity item. Returns the run's first
 * row index, or undefined when no run is active.
 */
function markRunning(items: ListItem[], rows: readonly TranscriptRow[]): number | undefined {
  const running = runningCountOf(rows);
  if (running === undefined) return undefined;
  const last = items.findLastIndex(
    (item) => item.kind === "activity" && item.rowIndex >= running.from,
  );
  const item = items[last];
  if (item?.kind === "activity") items[last] = { ...item, runningCount: running.count };
  return running.from;
}

function hasText(row: AssistantRowItem): boolean {
  return row.message.content.some((part) => part.type === "text" && part.text.trim() !== "");
}

/** True when the reply has a thinking block or a call before its first text. */
function hasLeadingSteps(row: AssistantRowItem): boolean {
  for (const part of row.message.content) {
    if (part.type === "text" && part.text.trim() !== "") return false;
    if (part.type === "toolCall" || (part.type === "thinking" && part.thinking.trim() !== "")) {
      return true;
    }
  }
  return false;
}

/** What an item puts on the rail: all of it, its leading steps (an answer), or nothing. */
function railMode(item: ListItem): RowRail["mode"] | undefined {
  if (item.kind === "activity") return "steps";
  const { row } = item;
  // The live row draws its own rail: its steps, then the text streaming under them.
  if (row.kind === "live") return "answer";
  if (row.kind !== "assistant") return undefined;
  if (item.turnEnd && hasText(row)) return hasLeadingSteps(row) ? "answer" : undefined;
  return "steps";
}

/**
 * Marks where each turn's rail starts and stops. Consecutive work items share one rail; it ends
 * at a turn's answer (after the answer's leading steps), at any other row, and under a row with a
 * fork card, so the rail never runs past the card.
 */
function placeRails(items: ListItem[], hasCard: (key: string) => boolean): void {
  const modes = items.map(railMode);
  const joinsNext = (index: number): boolean => {
    const item = items[index];
    if (item === undefined || modes[index] !== "steps" || hasCard(item.key)) return false;
    return modes[index + 1] !== undefined;
  };
  for (const [index, item] of items.entries()) {
    const mode = modes[index];
    if (mode === undefined) continue;
    const ends: RailEnds = { start: !joinsNext(index - 1), end: !joinsNext(index) };
    items[index] =
      item.kind === "activity" ? { ...item, rail: ends } : { ...item, rail: { ...ends, mode } };
  }
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * What an exploring run looked at: "Explored 3 files, 2 searches, 4 commands". Files count
 * distinct paths, so reading one file in three slices is one file.
 */
export function activityCounts(calls: readonly ToolCallPart[]): string {
  const files = new Set<string>();
  let searches = 0;
  let listings = 0;
  let commands = 0;
  let other = 0;
  for (const call of calls) {
    if (call.name === "read") files.add(callTarget(call));
    else if (call.name === "ls") listings += 1;
    else if (EXPLORE_TOOLS.has(call.name)) searches += 1;
    else if (shellCommand(call) !== undefined) commands += 1;
    else other += 1;
  }
  const parts = [
    files.size > 0 ? plural(files.size, "file", "files") : "",
    searches > 0 ? plural(searches, "search", "searches") : "",
    listings > 0 ? plural(listings, "folder", "folders") : "",
    commands > 0 ? plural(commands, "command", "commands") : "",
    other > 0 ? plural(other, "other call", "other calls") : "",
  ].filter((part) => part !== "");
  return `Explored ${parts.join(", ")}`;
}

/** What a call acts on, on one line: a command (without its leading `cd`), a path, a pattern. */
export function callTarget(call: ToolCallPart): string {
  const command = shellCommand(call);
  if (command !== undefined) return commandLabel(command);
  return summarizeArguments(call.arguments);
}

/** Chips an Explored line shows before `+N`. */
export const MAX_CHIPS = 4;

/** A chip's longest text; longer targets end in `…`. */
const CHIP_CHARS = 40;

/** A call as a chip: a read's file name, a command line, a search pattern. */
function chipOf(call: ToolCallPart): string {
  const target = callTarget(call);
  const short = call.name === "read" ? (target.split("/").at(-1) ?? target) : target;
  return short.length > CHIP_CHARS ? `${short.slice(0, CHIP_CHARS - 1)}…` : short;
}

/**
 * What an Explored line names: up to `MAX_CHIPS` distinct targets, in call order, and how many
 * more there are.
 */
export function activityChips(calls: readonly ToolCallPart[]): {
  readonly chips: readonly string[];
  readonly rest: number;
} {
  const distinct = [...new Set(calls.map(chipOf).filter((chip) => chip !== ""))];
  return { chips: distinct.slice(0, MAX_CHIPS), rest: Math.max(0, distinct.length - MAX_CHIPS) };
}

/** How long the run's replies took, summed; undefined when none has a duration. */
export function activityDuration(rows: readonly AssistantRowItem[]): number | undefined {
  const known = rows.flatMap((row) =>
    row.message.durationMs === undefined ? [] : [row.message.durationMs],
  );
  return known.length === 0 ? undefined : known.reduce((sum, ms) => sum + ms, 0);
}

/** "9 tool calls". */
export function formatCallCount(count: number): string {
  return `${count} tool ${count === 1 ? "call" : "calls"}`;
}
