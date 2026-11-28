/**
 * Tree workflow U7 approval: a spawn applies at once when you are in the conversation, and waits
 * on the plan card when an agent decides on its own.
 *
 * "In the conversation" means your own message started the spawner's current run. The chat's send
 * route records the `requestId` of your newest message per thread in `canopy.userSends`. Durable
 * keeps that input's submission `placed` while the run that owns it is active and moves it to
 * `done` when that run answers (`SubmissionRecord`, `pi-durable/dist/types.d.ts`), so a `placed`
 * submission during a tool call means your message is in this run.
 */
import type { Context } from "@earendil-works/chord/context";
import { type ConversationId, defineDocFamily, type Harness } from "@earendil-works/pi-durable";

export type UserSendDoc = { requestId: string };

/** `canopy.userSends`, keyed by thread id: the request id of the user's newest message. */
export const UserSends = defineDocFamily<UserSendDoc, UserSendDoc>({
  kind: "canopy.userSends",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => true,
});

/** Record the user's newest message to `threadId`. */
export async function recordUserSend(input: {
  readonly harness: Harness;
  readonly threadId: string;
  readonly requestId: string;
  readonly context: Context;
}): Promise<void> {
  await input.harness.commit(async (tx) => {
    const row = await tx.doc(UserSends, input.threadId, { requestId: input.requestId });
    row.requestId = input.requestId;
  }, input.context);
}

/** True while the user's newest message to `threadId` belongs to its active run. */
export async function userInRun(input: {
  readonly harness: Harness;
  readonly projection: {
    thread(id: string): { readonly conversationId: ConversationId } | undefined;
  };
  readonly threadId: string;
  readonly context: Context;
}): Promise<boolean> {
  const thread = input.projection.thread(input.threadId);
  if (thread === undefined) return false;
  const sent = await input.harness.snapshot(UserSends, input.threadId, input.context);
  if (sent === undefined) return false;
  // `submissionByRequest` is on `Tx`; a read-only commit writes nothing (as `messages.ts` does).
  const submission = await input.harness.commit(
    (tx) => tx.submissionByRequest(thread.conversationId, sent.requestId),
    input.context,
  );
  return submission?.type === "input" && submission.status === "placed";
}
