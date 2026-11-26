/**
 * The WS boundary for thread topics (spec §5.5). The server relays Durable's `ConversationView`
 * and its Chord ops unchanged (`packages/server/src/features/sync/thread-topic.ts`), so the client
 * checks the envelope a renderer depends on and takes the rest from Durable's types. Older entries
 * from `GET /threads/:id/entries` (`thread-entries.ts`) cross the same check.
 */
import { assertValidOp, type Op } from "@earendil-works/chord/delta";
import type {
  ConversationView,
  EntryRecord,
  InboxState,
  LiveState,
} from "@earendil-works/pi-durable";
import { z } from "zod";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEntryShape(value: unknown): value is EntryRecord {
  return (
    isRecord(value) &&
    typeof value.id === "number" &&
    typeof value.conversationId === "number" &&
    typeof value.kind === "string" &&
    (value.model === undefined || Array.isArray(value.model))
  );
}

/**
 * Checks what the client reads: the conversation id, entries with numeric ids, kinds and an
 * optional `model` array, and `docs` as a record of objects. Message bodies inside `model` and doc
 * fields are Durable's own types; the server relays Durable's value unchanged.
 */
function isConversationViewShape(value: unknown): value is ConversationView {
  if (!isRecord(value)) return false;
  const { conversation, entries, before, docs } = value;
  return (
    isRecord(conversation) &&
    typeof conversation.id === "number" &&
    Array.isArray(entries) &&
    entries.every(isEntryShape) &&
    (before === undefined || typeof before === "number") &&
    isRecord(docs) &&
    Object.values(docs).every(isRecord)
  );
}

const ConversationViewSchema = z.custom<ConversationView>(isConversationViewShape, {
  message: "thread.value is not a Durable ConversationView",
});

/** A `thread.value` payload as Durable's `ConversationView`. Throws a zod error otherwise. */
export function parseThreadValue(value: unknown): ConversationView {
  return ConversationViewSchema.parse(value);
}

const EntriesSchema = z.array(
  z.custom<EntryRecord>(isEntryShape, { message: "entry is not a Durable EntryRecord" }),
);

/**
 * `GET /threads/:id/entries` items as Durable `EntryRecord`s, checked like a view's entries. Throws a
 * zod error otherwise.
 */
export function parseEntries(items: readonly unknown[]): EntryRecord[] {
  return EntriesSchema.parse(items);
}

/** A `thread.ops` payload as Chord ops; `assertValidOp` checks each op's shape and paths. */
export function parseThreadOps(ops: unknown): Op[] {
  if (!Array.isArray(ops)) throw new TypeError("thread.ops carries no op array");
  return ops.map((op: unknown) => {
    assertValidOp(op);
    return op;
  });
}

// ---- conversation docs the chat reads (Durable mounts them by doc kind) ----

const LIVE_KIND = "pi.live";
const INBOX_KIND = "pi.inbox";

function isOptional(value: unknown, check: (value: unknown) => boolean): boolean {
  return value === undefined || check(value);
}

function isLiveShape(value: unknown): value is LiveState {
  return (
    isRecord(value) &&
    isOptional(value.run, isRecord) &&
    isOptional(value.generation, isRecord) &&
    isOptional(value.tools, Array.isArray) &&
    isOptional(
      value.runFailure,
      (failure) => isRecord(failure) && typeof failure.reason === "string",
    )
  );
}

function isInboxShape(value: unknown): value is InboxState {
  return isRecord(value) && Array.isArray(value.items) && value.items.every(isRecord);
}

const LiveStateSchema = z.custom<LiveState>(isLiveShape);
const InboxStateSchema = z.custom<InboxState>(isInboxShape);

/** The `pi.live` doc (in-flight generation, tool slots, run failure); empty when absent. */
export function liveOf(docs: ConversationView["docs"]): LiveState {
  const parsed = LiveStateSchema.safeParse(docs[LIVE_KIND]);
  return parsed.success ? parsed.data : {};
}

/** The `pi.inbox` doc (queued inputs not yet placed as entries); empty when absent. */
export function inboxOf(docs: ConversationView["docs"]): InboxState {
  const parsed = InboxStateSchema.safeParse(docs[INBOX_KIND]);
  return parsed.success ? parsed.data : { items: [] };
}
