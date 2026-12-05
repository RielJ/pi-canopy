/**
 * Reads one tree's turns from Storage for `aggregateTreeMetrics` (tree workflow M1).
 *
 * A turn is one `input` or `continue` submission. Submissions carry no timestamp, so the clock
 * comes from the entries: an input's own user entry, or its first assistant message. Entries are
 * walked in id order; an input's `entry` starts its turn, and a turn's `answer` ends it.
 *
 * Reads Storage directly, so the route and `scripts/tree-metrics.ts` share it, and the script can
 * read a harness file while the server is down.
 */
import type { Context } from "@earendil-works/chord/context";
import type {
  ConversationId,
  Cursor,
  EntryRecord,
  Storage,
  SubmissionRecord,
} from "@earendil-works/pi-durable";
import { ASK_USER_TOOL_NAMES } from "@pi-canopy/shared/threads/ask-user";
import { z } from "zod";
import { scanSessionFamily } from "@/lib/durable/scan-session-family";
import { StoredThreadDocSchema, ThreadDocs } from "@/features/threads/thread-docs";
import { classifyTurn } from "./classify-turn";
import type { MeasuredTurn, ModelRequest, ThreadTurns } from "./tree-metrics";

const TextPartSchema = z.object({ type: z.string(), text: z.string().optional() });

const UserMessageSchema = z.object({
  role: z.literal("user"),
  content: z.union([z.string(), z.array(TextPartSchema)]),
  timestamp: z.number(),
});

const AssistantMessageSchema = z.object({
  role: z.literal("assistant"),
  content: z.array(z.object({ type: z.string(), name: z.string().optional() })),
  usage: z.object({
    input: z.number(),
    output: z.number(),
    cacheRead: z.number(),
    cacheWrite: z.number(),
    cost: z.object({ total: z.number() }),
  }),
  timestamp: z.number(),
});

const ASK_USER_NAMES: ReadonlySet<string> = new Set(ASK_USER_TOOL_NAMES);

/** The fields of a submission that place a turn. */
export type TurnSubmission = {
  readonly type: "input" | "continue";
  readonly requestId: string | undefined;
  /** The input's user entry. */
  readonly entry: number | undefined;
  /** The turn's last entry. */
  readonly answer: number | undefined;
};

/** The fields of an entry the walk reads. */
export type TurnEntry = {
  readonly id: number;
  readonly model?: readonly unknown[];
};

type OpenTurn = {
  readonly submission: TurnSubmission;
  text: string | undefined;
  startedAt: number | undefined;
  readonly requests: ModelRequest[];
};

function userText(content: z.infer<typeof UserMessageSchema>["content"]): string {
  if (typeof content === "string") return content;
  return content.map((part) => part.text ?? "").join("");
}

function requestOf(message: z.infer<typeof AssistantMessageSchema>): ModelRequest {
  const { usage } = message;
  return {
    at: message.timestamp,
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    cost: usage.cost.total,
    asksUser: message.content.some(
      (part) =>
        part.type === "toolCall" && part.name !== undefined && ASK_USER_NAMES.has(part.name),
    ),
  };
}

/** Records an entry's messages on `turn`: a user message sets its text, assistant ones add requests. */
function addEntry(turn: OpenTurn, entry: TurnEntry, starts: boolean): void {
  for (const message of entry.model ?? []) {
    const user = UserMessageSchema.safeParse(message);
    if (user.success && starts) {
      turn.text = userText(user.data.content);
      turn.startedAt = user.data.timestamp;
      continue;
    }
    const assistant = AssistantMessageSchema.safeParse(message);
    if (!assistant.success) continue;
    turn.requests.push(requestOf(assistant.data));
    turn.startedAt ??= assistant.data.timestamp;
  }
}

/**
 * One thread's measured turns. `submissions` and `entries` are in id order and belong to this
 * conversation only (inherited entries are the parent's). A turn with no timed entry is dropped:
 * it cost nothing and has no clock.
 */
export function buildThreadTurns(input: {
  readonly threadId: string;
  readonly head: boolean;
  readonly mode: "discuss" | "build";
  readonly submissions: readonly TurnSubmission[];
  readonly entries: readonly TurnEntry[];
}): ThreadTurns {
  const open: OpenTurn[] = input.submissions.map((submission) => ({
    submission,
    text: undefined,
    startedAt: undefined,
    requests: [],
  }));
  const startOf = new Map<number, number>();
  for (const [index, turn] of open.entries()) {
    if (turn.submission.entry !== undefined) startOf.set(turn.submission.entry, index);
  }

  let current = 0;
  for (const entry of input.entries) {
    const start = startOf.get(entry.id);
    if (start !== undefined) current = start;
    const turn = open[current];
    if (turn === undefined) break;
    addEntry(turn, entry, start !== undefined);
    if (entry.id === turn.submission.answer) current += 1;
  }

  const turns: MeasuredTurn[] = [];
  for (const turn of open) {
    if (turn.startedAt === undefined) continue;
    const { kind, doneClick } = classifyTurn({
      requestId: turn.submission.requestId,
      text: turn.text,
      head: input.head,
      mode: input.mode,
      first: turns.length === 0,
    });
    turns.push({ kind, doneClick, startedAt: turn.startedAt, requests: turn.requests });
  }
  return { threadId: input.threadId, turns };
}

/** Durable conversation ids are positive safe integers. */
function isConversationId(value: number): value is ConversationId {
  return Number.isSafeInteger(value) && value > 0;
}

function turnSubmissionOf(record: SubmissionRecord): TurnSubmission | undefined {
  if (record.type === "write" || record.status === "queued") return undefined;
  return {
    type: record.type,
    requestId: record.requestId,
    entry: record.entry,
    answer: record.answer,
  };
}

export async function readSubmissions(
  storage: Storage,
  conversationId: ConversationId,
  context: Context,
): Promise<TurnSubmission[]> {
  const out: TurnSubmission[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanSubmissions(
      { conversationId, order: "ascending" },
      500,
      cursor,
      context,
    );
    for (const record of page.items) {
      const submission = turnSubmissionOf(record);
      if (submission !== undefined) out.push(submission);
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return out;
}

/** This conversation's own entries; a fork's scan also returns its parent's, which it skips. */
export async function readOwnEntries(
  storage: Storage,
  conversationId: ConversationId,
  context: Context,
): Promise<EntryRecord[]> {
  const out: EntryRecord[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanEntries(
      { conversationId, order: "ascending" },
      500,
      cursor,
      context,
    );
    for (const record of page.items) {
      if (record.conversationId === conversationId) out.push(record);
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return out;
}

export type CollectedTree = {
  readonly rootId: string;
  readonly title: string;
  readonly threads: ThreadTurns[];
};

/** Every thread of the tree rooted at `rootId`, deleted ones included (their tokens were spent). */
export async function collectTreeTurns(input: {
  readonly storage: Storage;
  readonly rootId: string;
  readonly context: Context;
}): Promise<CollectedTree | undefined> {
  const { storage, rootId, context } = input;
  const members = await scanSessionFamily({ storage, kind: ThreadDocs.definition.kind, context });
  const docs = members.flatMap((member) => {
    const parsed = StoredThreadDocSchema.safeParse(member.value);
    return parsed.success && parsed.data.rootId === rootId
      ? [{ id: member.key, doc: parsed.data }]
      : [];
  });
  const head = docs.find((row) => row.id === rootId);
  if (head === undefined) return undefined;

  const threads: ThreadTurns[] = [];
  for (const { id, doc } of docs) {
    const conversationId = Number(id);
    if (!isConversationId(conversationId)) continue;
    const [submissions, entries] = await Promise.all([
      readSubmissions(storage, conversationId, context),
      readOwnEntries(storage, conversationId, context),
    ]);
    threads.push(
      buildThreadTurns({ threadId: id, head: id === rootId, mode: doc.mode, submissions, entries }),
    );
  }
  return { rootId, title: head.doc.title, threads };
}
