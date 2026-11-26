/**
 * The thread topic (spec §5.5, FR-27, FR-29): one Durable conversation view watch per subscription,
 * relayed unchanged.
 *
 * - `Conversation.watch(context, window?)` (`pi-durable/dist/harness/types.d.ts:913-917`) returns a
 *   Chord `WatchHandle<ConversationView>` (`types.d.ts:919`). Its `value` is the first value at
 *   acquisition; `start(listener)` installs the sole listener and never calls it inline; each call
 *   is `{ kind: "value", value, ops, retired }` or `{ kind: "failed", error }`, and the ops advance
 *   the last delivered value (`@earendil-works/chord/dist/watch.d.ts:34-64`). So the relay sends
 *   `thread.value` with `handle.value`, then starts the listener and sends each non-empty `ops`.
 * - Resume: `ConversationWindow.from` (`dist/harness/view.d.ts:18-34`) starts the first value's
 *   window at that entry, inclusive, when at most `max` entries are at or after it; otherwise the
 *   window holds the newest entries and the client's `ConversationTranscript`
 *   (`dist/harness/transcript.d.ts:31-60`) records the missed range as a gap. A `from` past the
 *   newest entry starts the window empty with `before` set to the newest entry.
 * - `EntryId` is a branded number (`dist/types.d.ts:14-23`); `from` arrives as a decimal string.
 */
import type { Context } from "@earendil-works/chord/context";
import type {
  ConversationId,
  ConversationWatch,
  ConversationWindow,
  EntryId,
  Harness,
} from "@earendil-works/pi-durable";

/** Durable ids are positive safe integers minted by storage (`Storage.mintId`). */
export function isEntryId(value: number): value is EntryId {
  return Number.isSafeInteger(value) && value > 0;
}

/** The window for a client's `from`, or undefined when `from` is not a decimal entry id. */
export function windowFrom(from: string | undefined): ConversationWindow | undefined {
  if (from === undefined) return {};
  if (!/^[0-9]+$/.test(from)) return undefined;
  const id = Number(from);
  return isEntryId(id) ? { from: id } : undefined;
}

export type ThreadRelaySink = {
  /** The first value. */
  value(value: unknown): void;
  /** Ops that advance the last value. */
  ops(ops: unknown): void;
  /** The watch failed; Durable may recover and keep sending. */
  failed(error: unknown): void;
  /** The conversation was retired: no more values. */
  retired(): void;
};

/**
 * Open the watch and send its first value. The caller stops it with `stop()`. Undefined when the
 * conversation does not exist.
 */
export async function openThreadRelay({
  harness,
  conversationId,
  window,
  sink,
  context,
}: {
  harness: Harness;
  conversationId: ConversationId;
  window: ConversationWindow;
  sink: ThreadRelaySink;
  context: Context;
}): Promise<ConversationWatch | undefined> {
  const conversation = await harness.conversation(conversationId, context);
  if (conversation === undefined) return undefined;
  const handle = await conversation.watch(context, window);
  sink.value(handle.value);
  handle.start(async (call) => {
    if (call.kind === "failed") {
      sink.failed(call.error);
      return;
    }
    if (call.ops.length > 0) sink.ops(call.ops);
    if (call.retired) sink.retired();
  });
  return handle;
}
