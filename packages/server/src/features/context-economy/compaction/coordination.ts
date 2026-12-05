/**
 * Node context rec #6: the coordination state a compaction must not lose. pi-vcc keeps each ask,
 * answer and incoming question only as a one-line extract, and a compacted node that forgets an
 * open question asks again or never replies. This block lists them, read deterministically from
 * the raw history, after the pi-vcc summary:
 *
 * - the latest brief update's pointer line (the brief itself is in `canopy_context`, re-sent in
 *   full after every compaction, so it is never quoted here);
 * - the node's own `ask` calls with their answers, or as pending;
 * - questions other nodes asked it (`canopy.child_question`) with its `reply`, or as pending.
 *
 * Like the user-words block, it is recomputed from the source on every compaction and
 * `stripCoordination` removes it from an earlier summary before pi-vcc merges that summary.
 */
import type { Message } from "@earendil-works/pi-ai";
import {
  ASK_TOOL_NAME,
  MessageTargetSchema,
  REPLY_TOOL_NAME,
} from "@pi-canopy/shared/journal/messaging";
import {
  CHILD_QUESTION_ENTRY_KIND,
  ChildQuestionEntryDataSchema,
  QUESTION_ANSWERED_ENTRY_KIND,
  QuestionAnsweredEntryDataSchema,
} from "@pi-canopy/shared/threads/transcript-entries";
import { z } from "zod";
import { BRIEF_UPDATE_PREFIX } from "@/features/threads/tree-edit/brief-change";
import { AUTHORED_KINDS, userText } from "./user-words";

/** The fields of a Durable `EntryRecord` the block reads; every `EntryRecord` is one. */
export type CoordinationEntry = {
  readonly id: number;
  readonly kind: string;
  readonly model?: readonly Message[];
  readonly data?: unknown;
};

/** First line of the block; a line of a pi-vcc summary never begins this way. */
export const COORDINATION_HEADER =
  "[Coordination] Asks and answers from before this point, oldest first. `recall #N` reads an entry in full.";
const COORDINATION_FOOTER = "[/Coordination]";

/** The block's size limit; the oldest answered exchanges go first. */
export const COORDINATION_CHARS_MAX = 6_000;
const QUESTION_CHARS_MAX = 600;
const ANSWER_CHARS_MAX = 1_200;

const AskArgs = z.object({ to: MessageTargetSchema, question: z.string() });
const ReplyArgs = z.object({ askId: z.string(), answer: z.string() });
const AnswerDetails = z.object({ answer: z.string() });
const UserRoutedDetails = z.object({ routedTo: z.literal("you") });

/** One ask, given or received, with how it ended. */
export type Exchange = {
  /** The entry that holds the question. */
  readonly entryId: number;
  readonly question: string;
  /** Who asked whom, as the block shows it. */
  readonly label: string;
  /** `undefined` while the ask is open. */
  readonly outcome: string | undefined;
};

/** A brief update message is the server's, not the user's; the user-words block leaves it out. */
export function isBriefUpdate(text: string): boolean {
  return text.startsWith(BRIEF_UPDATE_PREFIX);
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)}…`;
}

function resultText(message: Extract<Message, { role: "toolResult" }>): string {
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

function targetName(to: z.infer<typeof MessageTargetSchema>): string {
  if (typeof to !== "string") return `the owner of ${to.ownerOf}`;
  return to === "you" ? "the user" : to;
}

/** `[Answer from X]` + answer → `Answer from X: <answer>`. */
function askOutcome(
  result: Extract<Message, { role: "toolResult" }>,
  userAfter: (entryId: number) => { entryId: number; text: string } | undefined,
  resultEntryId: number,
): string | undefined {
  const text = resultText(result);
  const header = /^\[Answer from ([^\]]+)\]/.exec(text);
  const details = AnswerDetails.safeParse(result.details);
  if (header !== null || details.success) {
    const from = header?.[1] ?? "the recipient";
    const answer = details.success ? details.data.answer : text.slice(header?.[0].length ?? 0);
    return `Answer (#${resultEntryId}, from ${from}): ${clip(answer, ANSWER_CHARS_MAX)}`;
  }
  if (UserRoutedDetails.safeParse(result.details).success) {
    const reply = userAfter(resultEntryId);
    return reply === undefined
      ? undefined
      : `The user's next message (#${reply.entryId}): ${clip(reply.text, ANSWER_CHARS_MAX)}`;
  }
  return `Result (#${resultEntryId}): ${clip(text, ANSWER_CHARS_MAX)}`;
}

/**
 * The asks among `entries` whose question comes before `before`, oldest first. Answers are looked
 * up in every entry, so one that came after the cut still closes its ask.
 */
export function exchanges(entries: readonly CoordinationEntry[], before: number): Exchange[] {
  const sorted = entries.toSorted((a, b) => a.id - b.id);
  const results = new Map<
    string,
    { entryId: number; message: Extract<Message, { role: "toolResult" }> }
  >();
  /** Answers to incoming asks, oldest first; a `reply` call carries its id so its result can be checked. */
  const answers: { entryId: number; askId: string; answer: string; callId?: string }[] = [];
  const userMessages: { entryId: number; text: string }[] = [];
  for (const entry of sorted) {
    if (entry.kind === QUESTION_ANSWERED_ENTRY_KIND) {
      const data = QuestionAnsweredEntryDataSchema.safeParse(entry.data);
      if (data.success)
        answers.push({ entryId: entry.id, askId: data.data.askId, answer: data.data.answer });
    }
    for (const message of entry.model ?? []) {
      if (message.role === "toolResult")
        results.set(message.toolCallId, { entryId: entry.id, message });
      if (message.role === "user" && AUTHORED_KINDS.has(entry.kind)) {
        const text = userText(message);
        if (!isBriefUpdate(text)) userMessages.push({ entryId: entry.id, text });
      }
      if (message.role !== "assistant") continue;
      for (const part of message.content) {
        if (part.type !== "toolCall" || part.name !== REPLY_TOOL_NAME) continue;
        const args = ReplyArgs.safeParse(part.arguments);
        if (args.success)
          answers.push({
            entryId: entry.id,
            askId: args.data.askId,
            answer: args.data.answer,
            callId: part.id,
          });
      }
    }
  }
  // A reply answers only once its result is in and is not an error: a refused or
  // still-running reply leaves the ask open.
  const replies = new Map<string, { entryId: number; answer: string }>();
  for (const { callId, ...answer } of answers) {
    if (callId !== undefined) {
      const result = results.get(callId);
      if (result === undefined || result.message.isError) continue;
    }
    replies.set(answer.askId, { entryId: answer.entryId, answer: answer.answer });
  }
  const userAfter = (entryId: number) => userMessages.find((message) => message.entryId > entryId);
  const out: Exchange[] = [];
  for (const entry of sorted) {
    if (entry.id >= before) break;
    if (entry.kind === CHILD_QUESTION_ENTRY_KIND) {
      const data = ChildQuestionEntryDataSchema.safeParse(entry.data);
      if (!data.success || data.data.askId === undefined) continue;
      const askId = data.data.askId;
      const reply = replies.get(askId);
      out.push({
        entryId: entry.id,
        question: data.data.summary,
        label: `"${data.data.title}" asked you (askId ${askId})`,
        outcome:
          reply === undefined
            ? undefined
            : `You replied (#${reply.entryId}): ${clip(reply.answer, ANSWER_CHARS_MAX)}`,
      });
      continue;
    }
    for (const message of entry.model ?? []) {
      if (message.role !== "assistant") continue;
      for (const part of message.content) {
        if (part.type !== "toolCall" || part.name !== ASK_TOOL_NAME) continue;
        const args = AskArgs.safeParse(part.arguments);
        if (!args.success) continue;
        const result = results.get(part.id);
        out.push({
          entryId: entry.id,
          question: args.data.question,
          label: `You asked ${targetName(args.data.to)}`,
          outcome:
            result === undefined
              ? undefined
              : askOutcome(result.message, userAfter, result.entryId),
        });
      }
    }
  }
  return out;
}

/** The newest brief update before `before`: its entry id and its pointer line, without the diff. */
export function latestBriefUpdate(
  entries: readonly CoordinationEntry[],
  before: number,
): { readonly entryId: number; readonly head: string } | undefined {
  let latest: { entryId: number; head: string } | undefined;
  for (const entry of entries) {
    if (entry.id >= before || !AUTHORED_KINDS.has(entry.kind)) continue;
    if (latest !== undefined && entry.id < latest.entryId) continue;
    const first = entry.model?.[0];
    if (first?.role !== "user") continue;
    const text = userText(first);
    if (isBriefUpdate(text)) latest = { entryId: entry.id, head: text.split("\n")[0] ?? text };
  }
  return latest;
}

function exchangeText(exchange: Exchange): string {
  const question = `#${exchange.entryId} ${exchange.label}: ${clip(exchange.question, QUESTION_CHARS_MAX)}`;
  return `${question}\n  ${exchange.outcome ?? "Pending: no answer yet."}`;
}

/**
 * The block, or "" when there is nothing to keep. Over `max`, drops the oldest answered exchanges
 * first, then the oldest pending ones, and lists the dropped entry ids for `recall`.
 */
export function coordinationBlock(input: {
  readonly entries: readonly CoordinationEntry[];
  /** The first kept entry: only what comes before it is summarized. */
  readonly before: number;
  readonly max?: number;
}): string {
  const max = input.max ?? COORDINATION_CHARS_MAX;
  const brief = latestBriefUpdate(input.entries, input.before);
  const kept = exchanges(input.entries, input.before);
  if (brief === undefined && kept.length === 0) return "";
  const briefLine =
    brief === undefined
      ? undefined
      : `Latest brief change (#${brief.entryId}): ${brief.head} The current brief is the one in canopy_context.`;
  const dropped: number[] = [];
  const render = (): string => {
    const lines = [COORDINATION_HEADER];
    if (briefLine !== undefined) lines.push(briefLine);
    if (dropped.length > 0) {
      lines.push(
        `Older asks, not shown: ${dropped
          .toSorted((a, b) => a - b)
          .map((id) => `#${id}`)
          .join(", ")}.`,
      );
    }
    for (const exchange of kept) lines.push(exchangeText(exchange));
    lines.push(COORDINATION_FOOTER);
    return lines.join("\n");
  };
  let block = render();
  while (block.length > max && kept.length > 0) {
    const answered = kept.findIndex((exchange) => exchange.outcome !== undefined);
    const [removed] = kept.splice(answered >= 0 ? answered : 0, 1);
    if (removed !== undefined) dropped.push(removed.entryId);
    block = render();
  }
  return block.length <= max ? block : block.slice(0, max);
}

/** An earlier summary without the block (and anything after it). */
export function stripCoordination(summary: string): string {
  const at = summary.indexOf(`\n\n${COORDINATION_HEADER}`);
  return at < 0 ? summary : summary.slice(0, at);
}
