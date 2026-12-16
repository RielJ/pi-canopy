/**
 * Option1-rewrite slice 39f: a message from the HEAD of a pi tree to the driver that launched it.
 * The driver is a thread; the HEAD is not, so the message reaches it through the Harness, the way
 * `send` from a thread HEAD does: steered into a running turn, else written without starting one.
 * The driver reads a written message at its next turn.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness, SubmissionDraft } from "@earendil-works/pi-durable";
import {
  NODE_MESSAGE_ENTRY_KIND,
  type NodeMessageEntryData,
} from "@pi-canopy/shared/threads/transcript-entries";
import type { ThreadProjection } from "@/features/threads/views/projection";

export type PiHeadMail = {
  readonly driverId: string;
  /** The HEAD that wrote it. */
  readonly from: { readonly id: string; readonly title: string };
  readonly text: string;
  /** Unique per message: the Harness applies a submission with a known request id once. */
  readonly requestId: string;
};

/** `gone`: the driver was deleted, so the message has nowhere to go. */
export type PiHeadMailResult = "delivered" | "gone";

export function createPiHeadMail(input: {
  readonly harness: Pick<Harness, "conversation" | "commit">;
  readonly projection: Pick<ThreadProjection, "thread">;
  /** Whether the thread's run is active now. */
  readonly running: (threadId: string) => boolean;
  readonly now: () => number;
  readonly context: Context;
}): (mail: PiHeadMail) => Promise<PiHeadMailResult> {
  const { harness, projection, context } = input;
  return async (mail) => {
    const driver = projection.thread(mail.driverId);
    if (driver === undefined || driver.doc.deletedAt !== undefined) return "gone";
    const conversation = await harness.conversation(driver.conversationId, context);
    if (conversation === undefined) return "gone";
    const content = `[Message from "${mail.from.title}" (${mail.from.id}), HEAD of a tree you launched]\n\n${mail.text}`;
    const data = {
      fromThreadId: mail.from.id,
      title: mail.from.title,
      summary: mail.text,
    } satisfies NodeMessageEntryData;
    const submit = (draft: SubmissionDraft) =>
      harness.commit(async (tx) => {
        await conversation.submit(tx, draft);
      }, context);
    if (input.running(mail.driverId)) {
      try {
        await submit({
          type: "input",
          content,
          whenBusy: "steer",
          // The driver went idle meanwhile: the message waits instead of starting a turn.
          whenIdle: "reject",
          onAbort: "keep",
          requestId: mail.requestId,
          entry: { kind: NODE_MESSAGE_ENTRY_KIND, data },
        });
        return "delivered";
      } catch {
        // Refused because the turn ended: write it below.
      }
    }
    await submit({
      type: "write",
      requestId: `${mail.requestId}:wait`,
      entry: {
        kind: NODE_MESSAGE_ENTRY_KIND,
        model: [{ role: "user", content, timestamp: input.now() }],
        data: { ...data, passive: true } satisfies NodeMessageEntryData,
      },
    });
    return "delivered";
  };
}
