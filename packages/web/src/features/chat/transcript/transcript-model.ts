/**
 * The transcript as rows a renderer draws (FR-30, FR-32): Durable entries joined with their tool
 * results, plus the outline and failure wording. Pure; no React.
 */
import type {
  EntryRecord,
  InboxItem,
  RunFailure,
  RunFailureReason,
  TranscriptItem,
} from "@earendil-works/pi-durable";
import {
  CANOPY_NOTICE_KIND,
  CanopyNoticeDataSchema,
  PULLED_SUMMARY_ENTRY_KIND,
  ROLL_UP_ENTRY_KIND,
  TREE_DONE_ENTRY_KIND,
  TREE_MILESTONE_ENTRY_KIND,
  TreeMilestoneEntryDataSchema,
  CHILD_QUESTION_ENTRY_KIND,
  ChildQuestionEntryDataSchema,
  NODE_MESSAGE_ENTRY_KIND,
  PARENT_ANSWER_ENTRY_KIND,
  PulledSummaryEntryDataSchema,
  QUESTION_ANSWERED_ENTRY_KIND,
  QuestionAnsweredEntryDataSchema,
  SYNTHESIS_ENTRY_KIND,
} from "@pi-canopy/shared/threads/transcript-entries";
import { FINISH_TOOL_NAME } from "@pi-canopy/shared/journal/finish";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import { AskUserArgsSchema, isAskUserToolName } from "@pi-canopy/shared/threads/ask-user";
import { isOutputLimitNotice } from "@pi-canopy/shared/threads/output-limit";
import { Lexer, type Token } from "marked";
import { BOLD_TITLE_LEVEL, boldTitleLabel } from "../content/bold-title";
import { parseSynthesis, synthesisBranches, type SynthesisBranch } from "./synthesis";

type ModelMessage = NonNullable<EntryRecord["model"]>[number];
export type UserMessage = Extract<ModelMessage, { role: "user" }>;
export type AssistantMessage = Extract<ModelMessage, { role: "assistant" }>;
export type ToolResultMessage = Extract<ModelMessage, { role: "toolResult" }>;
export type AssistantPart = AssistantMessage["content"][number];
export type ToolCallPart = Extract<AssistantPart, { type: "toolCall" }>;
export type ImagePart = {
  readonly type: "image";
  readonly data: string;
  readonly mimeType: string;
};

export type TranscriptRow =
  | { readonly kind: "user"; readonly key: string; readonly message: UserMessage }
  | {
      readonly kind: "assistant";
      readonly key: string;
      readonly message: AssistantMessage;
      /** The result of each tool call in `message.content`, by call id; missing while running. */
      readonly results: ReadonlyMap<string, ToolResultMessage>;
    }
  | ({ readonly kind: "notice"; readonly key: string } & Notice)
  | { readonly kind: "gap"; readonly key: string }
  | { readonly kind: "earlier"; readonly key: string }
  /** The run in flight: its partial answer, retries and running tools (read from `pi.live`). */
  | { readonly kind: "live"; readonly key: string }
  /** An input waiting in `pi.inbox` for the run to end (`followUp`) or for its next turn (`steer`). */
  | {
      readonly kind: "queued";
      readonly key: string;
      readonly mode: "followUp" | "steer";
      readonly text: string;
    }
  | { readonly kind: "failure"; readonly key: string; readonly text: string }
  /** Multi-tree Grow FR-V5: one of the driver's trees reached a milestone. One line, no buttons. */
  | {
      readonly kind: "milestone";
      readonly key: string;
      readonly rootId: string;
      readonly title: string;
      readonly text: string;
    }
  /** The parent's synthesis input after its fork group settled: a system row, not a bubble. */
  | {
      readonly kind: "synthesis";
      readonly key: string;
      readonly branches: readonly SynthesisBranch[];
      readonly text: string;
    }
  /**
   * A Done thread's summary pulled in as context (W10.2), or a sub-head's roll-up (thread-structure
   * FR-L2): a notice row, not a bubble.
   */
  | {
      readonly kind: "pulled";
      readonly key: string;
      readonly via: PulledVia;
      readonly fromThreadId: string;
      readonly title: string;
      readonly summary: string;
      /**
       * A question this thread answered without a turn here (C5b), from the
       * `canopy.question_answered` entry with the same ask id. `copy`: a Done thread answered from a
       * read-only copy of its chat. `records`: the answer was quoted from its records, unwoken.
       */
      readonly answer?: QuestionAnswer;
    };

export interface QuestionAnswer {
  readonly text: string;
  readonly from: "copy" | "records";
}

/**
 * A system line: Durable's bookkeeping (`compaction`, `reset`) or a pi-canopy notice:
 * `merge_conflict` (M4.2) lists the conflicted files under its line; `skill_missing` (FR-S7) and
 * `extension_failed` (FR-E10), `sign_off` (tree workflow K8), `budget_reached` (K10) and
 * `edit_landing` (tree-roles FR-DE5) show the
 * server's `text`; `reopen_stopped` (thread-structure FR-R1,
 * FR-R2) lists the parent's verdicts under its line.
 */
export type Notice =
  | {
      readonly notice:
        | "compaction"
        | "reset"
        | "skill_missing"
        | "extension_failed"
        | "sign_off"
        | "budget_reached"
        | "edit_landing"
        | "output_limit";
      readonly text: string;
    }
  | { readonly notice: "merge_conflict"; readonly text: string; readonly files: readonly string[] }
  | {
      readonly notice: "reopen_stopped";
      readonly text: string;
      readonly verdicts: readonly { readonly tag: string; readonly feedback: string }[];
    };

export type NoticeKind = Notice["notice"];

/** The line for the server's retry notice after a reply hit the output limit. */
export const OUTPUT_LIMIT_ROW_TEXT =
  "The reply hit the output limit. Asked the agent to try again, shorter.";
/** A reply that stopped at the output limit (`stopReason: "length"`). Its tool calls never ran. */
export const OUTPUT_LIMIT_REPLY_TEXT = "Cut off at the output limit";

/**
 * Entry kinds that carry no message: a system line each. A `canopy.notice` whose data this client
 * cannot read shows nothing rather than a wrong line.
 */
const NOTICE_KINDS: Readonly<Record<string, (entry: EntryRecord) => Notice | undefined>> = {
  "pi.compaction": () => ({
    notice: "compaction",
    text: "Earlier messages were summarized to fit the context window.",
  }),
  "pi.reset": () => ({ notice: "reset", text: "The context was reset here." }),
  [CANOPY_NOTICE_KIND]: (entry) => {
    const parsed = CanopyNoticeDataSchema.safeParse(entry.data);
    if (!parsed.success) return undefined;
    const data = parsed.data;
    switch (data.cause) {
      case "merge_conflict":
        return {
          notice: "merge_conflict",
          text: `Merging ${data.dependency} into ${data.branch} conflicted`,
          files: data.files,
        };
      case "skill_missing":
      case "extension_failed":
      case "sign_off":
      case "budget_reached":
      case "edit_landing":
        return { notice: data.cause, text: data.text };
      case "reopen_stopped":
        return { notice: data.cause, text: data.text, verdicts: data.verdicts };
      default: {
        const unknown: never = data;
        return unknown;
      }
    }
  },
};

/**
 * How a quiet row of another thread's text reached this chat: a pulled summary (W10.2), a
 * sub-head's roll-up, a child's question, a parent's answer, or the HEAD's note that its whole
 * tree finished (thread-structure FR-L2, FR-E1, FR-L6).
 */
export type PulledVia = "pull" | "roll_up" | "question" | "answer" | "message" | "tree_done";

/** Entry kinds that carry `PulledSummaryEntryData`, each drawn as one quiet row. */
const PULLED_VIA: Readonly<Record<string, PulledVia>> = {
  [PULLED_SUMMARY_ENTRY_KIND]: "pull",
  [ROLL_UP_ENTRY_KIND]: "roll_up",
  [CHILD_QUESTION_ENTRY_KIND]: "question",
  [PARENT_ANSWER_ENTRY_KIND]: "answer",
  [NODE_MESSAGE_ENTRY_KIND]: "message",
  [TREE_DONE_ENTRY_KIND]: "tree_done",
};

/** A pulled row; a question gets the answer this thread gave it, when there is one. */
function pulledRow(
  entry: EntryRecord,
  via: PulledVia,
  answers: ReadonlyMap<string, QuestionAnswer>,
): Extract<TranscriptRow, { kind: "pulled" }> | undefined {
  const key = String(entry.id);
  if (via !== "question") {
    const pulled = PulledSummaryEntryDataSchema.safeParse(entry.data);
    return pulled.success ? { kind: "pulled", key, via, ...pulled.data } : undefined;
  }
  const asked = ChildQuestionEntryDataSchema.safeParse(entry.data);
  if (!asked.success) return undefined;
  const { askId, ...data } = asked.data;
  const answer = askId === undefined ? undefined : answers.get(askId);
  const row = { kind: "pulled", key, via, ...data } as const;
  return answer === undefined ? row : { ...row, answer };
}

function firstMessage(entry: EntryRecord): ModelMessage | undefined {
  return entry.model?.[0];
}

/**
 * Rows for `items`. A tool result joins the assistant message that called it; a result's row is
 * rebuilt when it arrives, and every other row keeps its message object.
 */
export function toRows(items: readonly TranscriptItem[]): TranscriptRow[] {
  const results = new Map<string, ToolResultMessage>();
  const answers = new Map<string, QuestionAnswer>();
  for (const item of items) {
    if (item.kind !== "entry") continue;
    const message = firstMessage(item.entry);
    if (message?.role === "toolResult") results.set(message.toolCallId, message);
    if (item.entry.kind === QUESTION_ANSWERED_ENTRY_KIND) {
      const answered = QuestionAnsweredEntryDataSchema.safeParse(item.entry.data);
      if (answered.success) {
        const { askId, answer, source } = answered.data;
        answers.set(askId, { text: answer, from: source === undefined ? "copy" : "records" });
      }
    }
  }

  const rows: TranscriptRow[] = [];
  for (const item of items) {
    if (item.kind === "earlier") {
      rows.push({ kind: "earlier", key: "earlier" });
      continue;
    }
    if (item.kind === "gap") {
      rows.push({ kind: "gap", key: `gap-${item.after}` });
      continue;
    }
    const { entry } = item;
    const key = String(entry.id);
    // Before the message check: the entry also carries the text the model reads as a user message.
    // Data this client cannot read shows nothing rather than that text as a bubble.
    const via = PULLED_VIA[entry.kind];
    if (via !== undefined) {
      const row = pulledRow(entry, via, answers);
      if (row !== undefined) rows.push(row);
      continue;
    }
    // Shown under its question row above.
    if (entry.kind === QUESTION_ANSWERED_ENTRY_KIND) continue;
    // Before the message check too: the entry carries the milestone text the driver reads.
    if (entry.kind === TREE_MILESTONE_ENTRY_KIND) {
      const data = TreeMilestoneEntryDataSchema.safeParse(entry.data);
      if (data.success) {
        const { rootId, title, text } = data.data;
        rows.push({ kind: "milestone", key, rootId, title, text });
      }
      continue;
    }
    const toNotice = NOTICE_KINDS[entry.kind];
    if (toNotice !== undefined) {
      const notice = toNotice(entry);
      if (notice !== undefined) rows.push({ kind: "notice", key, ...notice });
      continue;
    }
    const message = firstMessage(entry);
    if (message?.role === "user") {
      const text = userText(message.content);
      // The server's retry after a reply hit the output limit: a system line, not the user's words.
      if (isOutputLimitNotice(text)) {
        rows.push({ kind: "notice", key, notice: "output_limit", text: OUTPUT_LIMIT_ROW_TEXT });
        continue;
      }
      const branches =
        entry.kind === SYNTHESIS_ENTRY_KIND ? synthesisBranches(text) : parseSynthesis(text);
      rows.push(
        branches === undefined
          ? { kind: "user", key, message }
          : { kind: "synthesis", key, branches, text },
      );
    } else if (message?.role === "assistant") {
      const own = new Map<string, ToolResultMessage>();
      for (const part of message.content) {
        if (part.type !== "toolCall") continue;
        const result = results.get(part.id);
        if (result !== undefined) own.set(part.id, result);
      }
      rows.push({ kind: "assistant", key, message, results: own });
    }
  }
  return rows;
}

/**
 * `next`, reusing each row of `previous` that draws the same thing, so a memoized row keeps its
 * props. Returns `previous` itself when nothing changed.
 */
export function reconcileRows(
  previous: readonly TranscriptRow[],
  next: readonly TranscriptRow[],
): readonly TranscriptRow[] {
  const byKey = new Map(previous.map((row) => [row.key, row]));
  let changed = previous.length !== next.length;
  const rows = next.map((row, index) => {
    const old = byKey.get(row.key);
    const kept = old !== undefined && sameRow(old, row) ? old : row;
    if (kept !== previous[index]) changed = true;
    return kept;
  });
  return changed ? rows : previous;
}

/** True when both rows draw the same thing: same messages, same tool results. */
export function sameRow(a: TranscriptRow, b: TranscriptRow): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.key !== b.key) return false;
  switch (a.kind) {
    case "user":
      return b.kind === "user" && a.message === b.message;
    case "assistant": {
      if (b.kind !== "assistant" || a.message !== b.message) return false;
      if (a.results.size !== b.results.size) return false;
      for (const [id, result] of a.results) if (b.results.get(id) !== result) return false;
      return true;
    }
    case "notice":
      return b.kind === "notice" && a.text === b.text;
    case "queued":
      return b.kind === "queued" && a.mode === b.mode && a.text === b.text;
    case "failure":
      return b.kind === "failure" && a.text === b.text;
    case "milestone":
      return b.kind === "milestone" && a.text === b.text && a.rootId === b.rootId;
    case "synthesis":
      return b.kind === "synthesis" && a.text === b.text;
    case "pulled":
      return (
        b.kind === "pulled" && a.via === b.via && a.title === b.title && a.summary === b.summary
      );
    case "gap":
    case "earlier":
    case "live":
      return true;
    default: {
      const exhaustive: never = a;
      return exhaustive;
    }
  }
}

// ---- message content ----

type UserContent = UserMessage["content"];

/** The text of user content (a string, or its text parts joined). */
export function userText(content: UserContent): string {
  if (typeof content === "string") return content;
  return content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
}

export function userImages(content: UserContent): ImagePart[] {
  if (typeof content === "string") return [];
  return content.flatMap((part) => (part.type === "image" ? [part] : []));
}

/** The text an assistant message shows (its text parts, in order). */
export function assistantText(message: Pick<AssistantMessage, "content">): string {
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
}

export function toolResultText(result: ToolResultMessage): string {
  return result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

export function toolResultImages(result: ToolResultMessage): ImagePart[] {
  return result.content.flatMap((part) => (part.type === "image" ? [part] : []));
}

/** The question an `ask_user` call asks: its single question, or the first of its questions. */
function askedQuestion(call: ToolCallPart): string | undefined {
  const parsed = AskUserArgsSchema.safeParse(call.arguments);
  if (!parsed.success) return undefined;
  return "question" in parsed.data ? parsed.data.question : parsed.data.questions[0]?.question;
}

/** The outline line for a reply with no text: its question, plan, tools, failure, or stop. */
function replyFallbackLabel(message: AssistantMessage): string {
  // A cut-off reply's calls never ran, so naming them would mislead.
  if (message.stopReason === "length") return OUTPUT_LIMIT_REPLY_TEXT;
  const calls = message.content.filter((part) => part.type === "toolCall");
  const ask = calls.find((call) => isAskUserToolName(call.name));
  if (ask !== undefined) return outlineLabel(askedQuestion(ask) ?? "") || "Question for you";
  if (calls.some((call) => call.name === PROPOSE_THREADS_TOOL_NAME)) return "Proposed threads";
  const tools = calls.map((call) => call.name);
  if (tools.length > 0) return `Ran ${[...new Set(tools)].join(", ")}`;
  if (message.stopReason === "error") return "The model request failed";
  if (message.stopReason === "aborted") return "Stopped";
  return "Empty reply";
}

/** Rows for inbox inputs waiting for a boundary (sent while a run was active), oldest first. */
export function queuedRows(items: readonly InboxItem[]): TranscriptRow[] {
  return items.flatMap((item): TranscriptRow[] => {
    if (item.mode === "write") return [];
    const content = item.content;
    const text =
      typeof content === "string"
        ? content
        : content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
    return [{ kind: "queued", key: `queued-${item.id}`, mode: item.mode, text }];
  });
}

// ---- usage footer (FR-32) ----

export type UsageSummary = {
  readonly model: string;
  readonly input: number;
  readonly cacheWrite: number;
  readonly cacheRead: number;
  readonly output: number;
};

export function usageOf(message: AssistantMessage): UsageSummary {
  const { usage } = message;
  return {
    model: message.responseModel ?? message.model,
    input: usage.input,
    cacheWrite: usage.cacheWrite,
    cacheRead: usage.cacheRead,
    output: usage.output,
  };
}

/**
 * About how many tokens a fork at `anchorEntryId` (or the latest entry) inherits: the context of
 * the last reply at or before it (input, cache reads and writes, output). Undefined when no reply
 * comes before the anchor, or the anchor is not in the loaded transcript.
 */
export function inheritedTokens(
  items: readonly TranscriptItem[],
  anchorEntryId: string | undefined,
): number | undefined {
  let tokens: number | undefined;
  for (const item of items) {
    if (item.kind !== "entry") continue;
    const message = firstMessage(item.entry);
    if (message?.role === "assistant") {
      const usage = usageOf(message);
      tokens = usage.input + usage.cacheRead + usage.cacheWrite + usage.output;
    }
    if (String(item.entry.id) === anchorEntryId) return tokens;
  }
  return anchorEntryId === undefined ? tokens : undefined;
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

// ---- failures ----

const FAILURE_TEXT: Record<RunFailureReason, string> = {
  model_error: "The model request failed.",
  no_model: "No model is set for this thread.",
  aborted: "Stopped.",
  reset: "The run was reset.",
  faulted: "The run hit an internal error.",
  orphaned: "The run was lost when the server restarted.",
  interrupted: "The run was interrupted.",
  restart_limit: "The run kept crashing, so it was stopped.",
  nothing_to_answer: "There was nothing to answer.",
  turn_limit: "The run reached its turn limit.",
};

/** A failed run's reason as a sentence, with Durable's detail when it has one. */
export function describeFailure(failure: Pick<RunFailure, "reason" | "detail">): string {
  const text = FAILURE_TEXT[failure.reason];
  return failure.detail === undefined || failure.detail === "" ? text : `${text} ${failure.detail}`;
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
 * Headings per finished assistant message. Finished messages never change and keep their object
 * identity across updates, so each is lexed once; the run in flight is never lexed.
 */
const headingCache = new WeakMap<AssistantMessage, readonly Heading[]>();

function messageHeadings(message: AssistantMessage): readonly Heading[] {
  let headings = headingCache.get(message);
  if (headings === undefined) {
    headings = headingsOf(
      message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])),
    );
    headingCache.set(message, headings);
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
 * Whether a reply gets an outline line: a turn's final reply (no tool calls, or a failed or
 * stopped request), or a step that waits on the user (an `ask_user` question or a
 * `propose_threads` plan). The steps between, progress notes and tool calls, are left out: the
 * outline lists what each turn ended with, so the user navigates by question and by the final
 * reply's headings. Tool calls decide it, not `stopReason`: some providers report "stop" on a
 * reply that ends in tool calls.
 */
function inOutline(message: AssistantMessage): boolean {
  const { stopReason } = message;
  if (stopReason === "error" || stopReason === "aborted" || stopReason === "length") return true;
  const calls = message.content.filter((part) => part.type === "toolCall");
  if (calls.length === 0) return true;
  // A build node's final reply carries its `finish` call, so it ends on a tool call too.
  return calls.some(
    (part) =>
      isAskUserToolName(part.name) ||
      part.name === PROPOSE_THREADS_TOOL_NAME ||
      part.name === FINISH_TOOL_NAME,
  );
}

/**
 * The outline of a transcript: its user messages, and for each turn the final reply (plus any
 * question or plan on the way) with its headings.
 */
/** Whether `outlineOf(rows)` lists anything, without lexing a reply's headings. */
export function hasOutline(rows: readonly TranscriptRow[]): boolean {
  return rows.some(
    (row) =>
      row.kind === "user" ||
      row.kind === "synthesis" ||
      (row.kind === "assistant" && inOutline(row.message)),
  );
}

export function outlineOf(rows: readonly TranscriptRow[]): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  rows.forEach((row, index) => {
    if (row.kind === "user") {
      const label =
        userLabel(userText(row.message.content)) ||
        (userImages(row.message.content).length > 0 ? "Image" : "Message");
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
    } else if (row.kind === "assistant" && inOutline(row.message)) {
      const headings = messageHeadings(row.message);
      const first = outlineLabel(assistantText(row.message));
      const labelIsHeading = first !== "" && first === headings[0]?.text;
      const label = first || headings[0]?.text || replyFallbackLabel(row.message);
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
