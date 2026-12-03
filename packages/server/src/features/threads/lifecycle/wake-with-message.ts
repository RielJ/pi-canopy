/**
 * Reopen a node (when Done) and store a message for it as `rebaseMessage`, which the auto-start
 * pass delivers once the node is idle. Used by regression checks (U5) and by merge-into-base
 * conflict routing (U8). A repeat with the same `requestId` does nothing.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { Logger } from "pino";
import { ThreadDocs } from "../thread-docs";
import type { ThreadProjection } from "../views/projection";
import { budgetPausedOf, waitingTreeOf } from "../views/views";
import { doneWaiters, reopenInTx } from "./lifecycle";

export type WakeTarget = {
  readonly threadId: string;
  readonly requestId: string;
  readonly text: string;
};

export type WakeWithMessage = (target: WakeTarget) => Promise<void>;

export function createWakeWithMessage(input: {
  readonly harness: Pick<Harness, "commit">;
  readonly projection: Pick<ThreadProjection, "threads" | "thread" | "forkGroup">;
  readonly log: Pick<Logger, "warn">;
  readonly context: Context;
}): WakeWithMessage {
  const { harness, projection, log, context } = input;
  const known = (id: string) => projection.thread(id);
  return async (target) => {
    const thread = projection.thread(target.threadId);
    if (thread === undefined) return;
    // K10: a tree at its spend budget wakes nothing on its own.
    if (budgetPausedOf(projection, thread) !== undefined) {
      log.warn({ threadId: target.threadId }, "wake skipped: the tree reached its budget");
      return;
    }
    // Multi-tree Grow FR-W4: a tree that waits for another wakes nothing.
    if (waitingTreeOf(projection, thread) !== undefined) {
      log.warn({ threadId: target.threadId }, "wake skipped: the tree waits for another tree");
      return;
    }
    const { forkGroupId } = thread.doc;
    const located = forkGroupId === null ? undefined : projection.forkGroup(forkGroupId);
    const parent = located === undefined ? undefined : projection.thread(located.parentId);
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, target.threadId, thread.doc);
      if (row.rebaseMessage?.requestId === target.requestId) return;
      if (row.lifecycle === "completed") {
        if (parent === undefined) return;
        const outcome = await reopenInTx(tx, {
          threadId: target.threadId,
          requestId: target.requestId,
          parentId: parent.conversationId,
          parentThreadId: parent.id,
          known,
          waiters: doneWaiters(projection.threads(), target.threadId),
        });
        if (outcome.kind === "conflict") {
          log.warn({ threadId: target.threadId, message: outcome.message }, "wake reopen refused");
          return;
        }
      }
      row.rebaseMessage = { requestId: target.requestId, text: target.text };
    }, context);
  };
}
