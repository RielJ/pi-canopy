/**
 * Display rules over the server's transcript rows (Q1): text of parts, usage numbers, and the
 * outline (FR-30, FR-31, FR-32). The server builds the rows (CT-2); nothing here folds history.
 * Pure; no React.
 */
import type {
  AssistantPart,
  ImagePart,
  ToolCallView,
  UserPart,
} from "@pi-canopy/shared/transcript/transcript-parts";
import type {
  AssistantRow,
  NoticeKind as ContractNoticeKind,
  NoticeRow,
  PulledRow,
  TranscriptRow as ContractTranscriptRow,
} from "@pi-canopy/shared/transcript/transcript-rows";
import { FINISH_TOOL_NAME } from "@pi-canopy/shared/canopy-tools/finish";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/canopy-tools/threads-tools";
import { AskUserArgsSchema, isAskUserToolName } from "@pi-canopy/shared/canopy-tools/ask-user";
import { Lexer, type Token } from "marked";
import { BOLD_TITLE_LEVEL, boldTitleLabel } from "../content/bold-title";

/** One transcript row, as the server sends it. */
export type TranscriptRow = ContractTranscriptRow;

/** An input the agent works on next: the reply before it ended its turn. */
export function startsTurn(row: TranscriptRow): boolean {
  return (
    row.kind === "user" ||
    row.kind === "synthesis" ||
    row.kind === "pulled" ||
    row.kind === "reviewBatch" ||
    (row.kind === "notice" && row.startsTurn === true)
  );
}

/** A system line's kind and text, with the files or verdicts some kinds list under it. */
export type Notice = Pick<NoticeRow, "notice" | "text" | "files" | "verdicts">;
export type NoticeKind = ContractNoticeKind;

/** The answer a pulled question got without a turn here (C5b). */
export type QuestionAnswer = NonNullable<PulledRow["answer"]>;

/** A reply that stopped at the output limit. Its tool calls never ran. */
export const OUTPUT_LIMIT_REPLY_TEXT = "Cut off at the output limit";

// ---- part content ----

/** The text of user parts, joined. */
export function userText(parts: readonly UserPart[]): string {
  return parts.flatMap((part) => (part.type === "text" ? [part.markdown] : [])).join("\n\n");
}

export function userImages(parts: readonly UserPart[]): ImagePart[] {
  return parts.flatMap((part) => (part.type === "image" ? [part] : []));
}

/** The text a reply shows (its text parts, in order). */
export function assistantText(parts: readonly AssistantPart[]): string {
  return parts.flatMap((part) => (part.type === "text" ? [part.markdown] : [])).join("\n\n");
}

/** A reply's tool calls, in order. */
export function toolCallsOf(parts: readonly AssistantPart[]): ToolCallView[] {
  return parts.flatMap((part) => (part.type === "toolCall" ? [part] : []));
}

/** A tool call's result text, or its error text when it failed; empty before it has a result. */
export function toolResultText(call: ToolCallView): string {
  return call.result?.text ?? call.error ?? "";
}

export function toolResultImages(call: ToolCallView): ImagePart[] {
  return call.result?.images ?? [];
}

/** The question an `ask_user` call asks: its single question, or the first of its questions. */
function askedQuestion(call: ToolCallView): string | undefined {
  const parsed = AskUserArgsSchema.safeParse(call.args);
  if (!parsed.success) return undefined;
  return "question" in parsed.data ? parsed.data.question : parsed.data.questions[0]?.question;
}

/** The outline line for a reply with no text: its question, plan, tools, failure, or stop. */
function replyFallbackLabel(row: AssistantRow): string {
  // A cut-off reply's calls never ran, so naming them would mislead.
  if (row.end === "outputLimit") return OUTPUT_LIMIT_REPLY_TEXT;
  const calls = toolCallsOf(row.parts);
  const ask = calls.find((call) => isAskUserToolName(call.name));
  if (ask !== undefined) return outlineLabel(askedQuestion(ask) ?? "") || "Question for you";
  if (calls.some((call) => call.name === PROPOSE_THREADS_TOOL_NAME)) return "Proposed threads";
  const tools = calls.map((call) => call.name);
  if (tools.length > 0) return `Ran ${[...new Set(tools)].join(", ")}`;
  if (row.end === "error") return "The model request failed";
  if (row.end === "stopped") return "Stopped";
  return "Empty reply";
}

// ---- usage footer (FR-32) ----

/**
 * About how many tokens a fork at `anchorKey` (or the latest row) inherits: the context of the last
 * turn-end usage at or before it (input, cache reads and writes, output). Undefined when no usage
 * comes before the anchor, or the anchor is not in the loaded transcript.
 */
export function inheritedTokens(
  rows: readonly TranscriptRow[],
  anchorKey: string | undefined,
): number | undefined {
  let tokens: number | undefined;
  for (const row of rows) {
    if (row.kind === "assistant" && row.usage != null) {
      const { input, output, cacheRead, cacheWrite } = row.usage;
      tokens = input + (cacheRead ?? 0) + (cacheWrite ?? 0) + output;
    }
    if (row.key === anchorKey) return tokens;
  }
  return anchorKey === undefined ? tokens : undefined;
}

const COUNT = new Intl.NumberFormat("en-US");

export function formatCount(value: number): string {
  return COUNT.format(value);
}

/**
 * A token count the way the usage footer shows it: `840`, `9.6k`, `128k`, `1.2M`. One decimal
 * below 10k and above 1M, whole thousands between.
 */
export function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0";
  if (value < 1000) return String(Math.round(value));
  if (value < 9950) return `${trimZero((value / 1000).toFixed(1))}k`;
  const thousands = Math.round(value / 1000);
  if (thousands < 1000) return `${thousands}k`;
  return `${trimZero((value / 1_000_000).toFixed(1))}M`;
}

function trimZero(fixed: string): string {
  return fixed.endsWith(".0") ? fixed.slice(0, -2) : fixed;
}

// ---- outline (FR-31) ----

/** A markdown heading of one message: `index` is its position among the message's headings. */
export type Heading = { readonly level: number; readonly text: string; readonly index: number };

/** One message in the outline, by its transcript row. */
export type OutlineEntry = {
  readonly key: string;
  /** The row's position in the transcript list. */
  readonly row: number;
  readonly role: "user" | "assistant";
  /** A user's message, or the first line of a reply. */
  readonly label: string;
  readonly headings: readonly Heading[];
  /** The reply's first line is its first heading, so the outline lists that heading once. */
  readonly labelIsHeading: boolean;
};

/** The plain text of inline tokens: emphasis, code and links lose their markup. */
function plainText(tokens: readonly Token[]): string {
  return tokens
    .map((token) => {
      if ("tokens" in token && Array.isArray(token.tokens)) return plainText(token.tokens);
      if (token.type === "html" || token.type === "br") return " ";
      return "text" in token && typeof token.text === "string" ? token.text : "";
    })
    .join("");
}

/** A top-level paragraph that is one short bold run: its label, or undefined (`content/bold-title`). */
function boldTitleOf(token: Token): string | undefined {
  if (token.type !== "paragraph" || !("tokens" in token) || !Array.isArray(token.tokens)) {
    return undefined;
  }
  const parts = token.tokens.filter(
    (part: Token) => !(part.type === "text" && "text" in part && part.text.trim() === ""),
  );
  const only = parts.length === 1 ? parts[0] : undefined;
  if (only?.type !== "strong" || !("tokens" in only) || !Array.isArray(only.tokens)) {
    return undefined;
  }
  return boldTitleLabel(plainText(only.tokens));
}

/**
 * Headings in document order, including those nested in quotes and lists (they render too). Bold
 * titles count only at the top level, the one place the renderer marks them.
 */
function collectHeadings(
  tokens: readonly Token[],
  into: Omit<Heading, "index">[],
  top = false,
): void {
  for (const token of tokens) {
    const title = top ? boldTitleOf(token) : undefined;
    if (title !== undefined) {
      into.push({ level: BOLD_TITLE_LEVEL, text: title });
      continue;
    }
    if (token.type === "heading" && "depth" in token && typeof token.depth === "number") {
      const text = plainText("tokens" in token && Array.isArray(token.tokens) ? token.tokens : [])
        .replaceAll(/\s+/g, " ")
        .trim();
      if (text !== "") into.push({ level: token.depth, text });
      continue;
    }
    if (token.type === "list" && "items" in token && Array.isArray(token.items)) {
      collectHeadings(token.items, into);
    } else if (token.type === "blockquote" && "tokens" in token && Array.isArray(token.tokens)) {
      collectHeadings(token.tokens, into);
    } else if (token.type === "list_item" && "tokens" in token && Array.isArray(token.tokens)) {
      collectHeadings(token.tokens, into);
    }
  }
}

/** The headings of markdown `texts` (a message's text parts, each rendered on its own). */
export function headingsOf(texts: readonly string[]): Heading[] {
  const found: Omit<Heading, "index">[] = [];
  for (const text of texts) collectHeadings(Lexer.lex(text, { gfm: true }), found, true);
  return found.map((heading, index) => ({ ...heading, index }));
}

/**
 * Headings per saved reply. The store keeps a row's object until the server replaces it, so each
 * is lexed once; the live row is never lexed.
 */
const headingCache = new WeakMap<AssistantRow, readonly Heading[]>();

function rowHeadings(row: AssistantRow): readonly Heading[] {
  let headings = headingCache.get(row);
  if (headings === undefined) {
    headings = headingsOf(
      row.parts.flatMap((part) => (part.type === "text" ? [part.markdown] : [])),
    );
    headingCache.set(row, headings);
  }
  return headings;
}

/** Inline markdown marks dropped from outline labels: code ticks, bold and underscores. */
const INLINE_MARKS = /`|\*\*|__/g;

/** A one-line label for a reply in the outline: its first non-empty line, without markup. */
export function outlineLabel(text: string): string {
  const line = text.split("\n").find((each) => each.trim() !== "") ?? "";
  const plain = line
    .replace(/^\s*#+\s*/, "")
    .replaceAll(INLINE_MARKS, "")
    .trim();
  return plain.length > 120 ? `${plain.slice(0, 119)}…` : plain;
}

/**
 * The `/skill:name` refs a message starts with, and the space after them. Same name pattern as
 * `content/skill-ref.tsx`.
 */
const LEADING_SKILL_REFS = /^(?:\/skill:[A-Za-z0-9][\w-]*(?: |$))+/;

/**
 * A user's message for the outline: all of it on one line, which the outline clamps to two.
 * Refs it starts with move after its words (F54), so a short label shows what was asked.
 */
function userLabel(text: string): string {
  const line = text.replaceAll(/\s+/g, " ").trim();
  const refs = LEADING_SKILL_REFS.exec(line)?.[0] ?? "";
  const words = line.slice(refs.length).replace(/^#+\s*/, "");
  const plain =
    refs === "" || words === "" ? line.replace(/^#+\s*/, "") : `${words} ${refs.trim()}`;
  return plain.length > 240 ? `${plain.slice(0, 239)}…` : plain;
}

const NO_HEADINGS: readonly Heading[] = [];

/**
 * Whether a reply gets an outline line: a turn's final reply (no tool calls, or a failed, stopped
 * or cut-off request), or a step that waits on the user (an `ask_user` question or a
 * `propose_threads` plan). The steps between, progress notes and tool calls, are left out: the
 * outline lists what each turn ended with, so the user navigates by question and by the final
 * reply's headings. Tool calls decide it, not `end`: some harnesses report "done" on a reply that
 * ends in tool calls.
 */
function inOutline(row: AssistantRow): boolean {
  if (row.end === "error" || row.end === "stopped" || row.end === "outputLimit") return true;
  const calls = toolCallsOf(row.parts);
  if (calls.length === 0) return true;
  // A build node's final reply carries its `finish` call, so it ends on a tool call too.
  return calls.some(
    (call) =>
      isAskUserToolName(call.name) ||
      call.name === PROPOSE_THREADS_TOOL_NAME ||
      call.name === FINISH_TOOL_NAME,
  );
}

/** Whether `outlineOf(rows)` lists anything, without lexing a reply's headings. */
export function hasOutline(rows: readonly TranscriptRow[]): boolean {
  return rows.some(
    (row) =>
      row.kind === "user" ||
      row.kind === "synthesis" ||
      (row.kind === "assistant" && inOutline(row)),
  );
}

/**
 * The outline of a transcript: its user messages, and for each turn the final reply (plus any
 * question or plan on the way) with its headings.
 */
export function outlineOf(rows: readonly TranscriptRow[]): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  rows.forEach((row, index) => {
    if (row.kind === "user") {
      const label =
        userLabel(userText(row.parts)) || (userImages(row.parts).length > 0 ? "Image" : "Message");
      entries.push({
        key: row.key,
        row: index,
        role: "user",
        label,
        headings: NO_HEADINGS,
        labelIsHeading: false,
      });
    } else if (row.kind === "synthesis") {
      entries.push({
        key: row.key,
        row: index,
        role: "user",
        label: "Fork settled",
        headings: NO_HEADINGS,
        labelIsHeading: false,
      });
    } else if (row.kind === "assistant" && inOutline(row)) {
      const headings = rowHeadings(row);
      const first = outlineLabel(assistantText(row.parts));
      const labelIsHeading = first !== "" && first === headings[0]?.text;
      const label = first || headings[0]?.text || replyFallbackLabel(row);
      entries.push({
        key: row.key,
        row: index,
        role: "assistant",
        label,
        headings,
        labelIsHeading,
      });
    }
  });
  return entries;
}

/**
 * One line of the outline tree. `depth` counts indent steps below the user's message: the reply's
 * first line is one step in, and its headings one more step per heading level.
 */
export type OutlineItem =
  | {
      readonly kind: "user" | "reply";
      readonly id: string;
      readonly key: string;
      readonly row: number;
      readonly label: string;
      readonly depth: number;
    }
  | {
      readonly kind: "heading";
      readonly id: string;
      readonly key: string;
      readonly row: number;
      readonly label: string;
      readonly depth: number;
      /** The heading's position among its message's markdown headings. */
      readonly index: number;
    };

/** The outline as the tree's lines, in transcript order. */
export function outlineItems(entries: readonly OutlineEntry[]): OutlineItem[] {
  const items: OutlineItem[] = [];
  for (const entry of entries) {
    const { key, row, label } = entry;
    if (entry.role === "user") {
      items.push({ kind: "user", id: key, key, row, label, depth: 0 });
      continue;
    }
    items.push({ kind: "reply", id: key, key, row, label, depth: 1 });
    const listed = entry.labelIsHeading ? entry.headings.slice(1) : entry.headings;
    // Depth follows the levels in use, so h1 then h3 (or a bold title, level 7) is one step.
    const levels = [...new Set(listed.map((heading) => heading.level))].sort((a, b) => a - b);
    for (const heading of listed) {
      items.push({
        kind: "heading",
        id: `${key}#${heading.index}`,
        key,
        row,
        label: heading.text,
        depth: 2 + levels.indexOf(heading.level),
        index: heading.index,
      });
    }
  }
  return items;
}

/**
 * The line whose section is at the top of the transcript: the last line that starts at or above
 * it. In the top row, a heading counts once it has reached the top (`headingsAbove` of them have).
 */
export function activeOutlineItem(
  items: readonly OutlineItem[],
  place: { readonly topRow: number; readonly headingsAbove: number },
): string | undefined {
  let id: string | undefined;
  for (const item of items) {
    if (item.row > place.topRow) break;
    if (item.row === place.topRow && item.kind === "heading" && item.index >= place.headingsAbove) {
      break;
    }
    id = item.id;
  }
  return id ?? items[0]?.id;
}
