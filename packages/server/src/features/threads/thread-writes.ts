/**
 * Small writes to a thread that several server features make outside a run: patch its
 * `canopy.threads` row, or append a display-only `canopy.notice` to its transcript.
 */
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import {
  CANOPY_NOTICE_KIND,
  type CanopyNoticeData,
} from "@pi-canopy/shared/threads/transcript-entries";
import { ThreadDocs } from "./thread-docs";
import type { ThreadProjection } from "./views/projection";

/** Changes fields of one thread's `canopy.threads` row, one harness commit per change. */
export function harnessThreadWriter(
  harness: Pick<Harness, "commit">,
  projection: Pick<ThreadProjection, "thread">,
  context: Context = BACKGROUND_CONTEXT,
): (threadId: string, patch: (row: ThreadDoc) => void) => Promise<void> {
  return async (threadId, patch) => {
    const thread = projection.thread(threadId);
    if (thread === undefined) return;
    await harness.commit(async (tx) => {
      patch(await tx.doc(ThreadDocs, threadId, thread.doc));
    }, context);
  };
}

/** Appends a `canopy.notice` to a thread's transcript (display only, no model message). */
export async function appendNotice({
  harness,
  projection,
  threadId,
  data,
}: {
  harness: Pick<Harness, "commit" | "conversation">;
  projection: Pick<ThreadProjection, "thread">;
  threadId: string;
  data: CanopyNoticeData;
}): Promise<void> {
  const thread = projection.thread(threadId);
  if (thread === undefined) return;
  const conversation = await harness.conversation(thread.conversationId, BACKGROUND_CONTEXT);
  if (conversation === undefined) return;
  await harness.commit(async (tx) => {
    await conversation.submit(tx, { type: "write", entry: { kind: CANOPY_NOTICE_KIND, data } });
  }, BACKGROUND_CONTEXT);
}
