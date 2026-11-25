/**
 * FR-30a activity grouping: a render-time pass over the transcript's rows. Four or more tool calls
 * in a row, with no assistant text between them, become one `activity` item that holds the
 * original rows. Rows keep their keys, so outline and plan anchors, fork card placement and
 * `reconcileRows` work on rows as before. Pure; no React.
 */
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import { shellCommand, summarizeArguments } from "../content/tool-block";
import { isAskUserToolName } from "@pi-canopy/shared/threads/ask-user";
import { outsideReadRequest } from "../outside-read/outside-read";
import type { OutlineEntry, ToolCallPart, TranscriptRow } from "./transcript-model";

export type AssistantRowItem = Extract<TranscriptRow, { kind: "assistant" }>;

/** Tool calls in a row that collapse into one activity item. */
export const MIN_ACTIVITY_CALLS = 4;

export type ListItem =
  | {
      readonly kind: "row";
      readonly key: string;
      readonly row: TranscriptRow;
      /** The row's index in the transcript's rows. */
      readonly rowIndex: number;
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
function isActivityRow(row: TranscriptRow, hasCard: (key: string) => boolean): boolean {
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
 * Groups runs of tool-only replies. `hasCard` names rows with a fork card under them; such a row
 * is never grouped, so a card is never hidden in a collapsed group.
 */
export function groupActivity(
  rows: readonly TranscriptRow[],
  hasCard: (key: string) => boolean = () => false,
): GroupedRows {
  const items: ListItem[] = [];
  const itemOfRow: number[] = [];
  let index = 0;
  while (index < rows.length) {
    const run: AssistantRowItem[] = [];
    const calls: ToolCallPart[] = [];
    for (let next = index; next < rows.length; next += 1) {
      const row = rows[next];
      if (row === undefined || row.kind !== "assistant" || !isActivityRow(row, hasCard)) break;
      run.push(row);
      calls.push(...toolCalls(row));
    }
    const first = run[0];
    if (first !== undefined && calls.length >= MIN_ACTIVITY_CALLS) {
      for (const _ of run) itemOfRow.push(items.length);
      items.push({ kind: "activity", key: first.key, rows: run, calls, rowIndex: index });
      index += run.length;
      continue;
    }
    const row = rows[index];
    if (row !== undefined) {
      itemOfRow.push(items.length);
      items.push({ kind: "row", key: row.key, row, rowIndex: index });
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

/** A tool call's kind as the summary counts it: singular and plural. */
function kindOf(name: string): readonly [string, string] {
  switch (name) {
    case "bash":
    case "run":
      return ["command", "commands"];
    case "read":
      return ["read", "reads"];
    case "edit":
      return ["edit", "edits"];
    case "write":
      return ["write", "writes"];
    case "grep":
      return ["grep", "greps"];
    case "find":
    case "glob":
      return ["glob", "globs"];
    case "ls":
      return ["listing", "listings"];
    default:
      return [`${name} call`, `${name} calls`];
  }
}

/** Counts by kind in order of first use: "2 globs, 1 grep, 1 command". */
export function activityCounts(calls: readonly ToolCallPart[]): string {
  const counts = new Map<string, { forms: readonly [string, string]; count: number }>();
  for (const call of calls) {
    const forms = kindOf(call.name);
    const entry = counts.get(forms[0]);
    if (entry === undefined) counts.set(forms[0], { forms, count: 1 });
    else entry.count += 1;
  }
  return [...counts.values()]
    .map(({ forms, count }) => `${count} ${count === 1 ? forms[0] : forms[1]}`)
    .join(", ");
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

/**
 * The outline with each activity group as one reply line, labelled with the group's counts, that
 * jumps to the group's first row (where the group renders). Grouped replies hold no text, so they
 * have no headings to lose.
 */
export function groupOutline(
  entries: readonly OutlineEntry[],
  items: readonly ListItem[],
): OutlineEntry[] {
  const groupOfRow = new Map<number, ActivityItem>();
  for (const item of items) {
    if (item.kind !== "activity") continue;
    for (let row = item.rowIndex; row < item.rowIndex + item.rows.length; row += 1) {
      groupOfRow.set(row, item);
    }
  }
  if (groupOfRow.size === 0) return [...entries];
  const result: OutlineEntry[] = [];
  for (const entry of entries) {
    const group = groupOfRow.get(entry.row);
    if (group === undefined) result.push(entry);
    else if (entry.row === group.rowIndex) {
      result.push({
        ...entry,
        key: group.key,
        label: activityCounts(group.calls),
        headings: [],
        labelIsHeading: false,
      });
    }
  }
  return result;
}

/** "9 tool calls". */
export function formatCallCount(count: number): string {
  return `${count} tool ${count === 1 ? "call" : "calls"}`;
}
