/**
 * The reopen cascade (thread-structure FR-R3), one step of the auto-start pass per thread.
 *
 * - Reopening a Build node marks its Done waiters (`rebaseOn`, written by `reopenInTx`).
 * - Once every marked blocker is Done again, the waiter is reopened in one commit with the merge
 *   message stored on it (`rebaseMessage`). Reopening it marks its own Done waiters, so the
 *   cascade runs down the chain one level per fix.
 * - The message goes out through the auto-start send with its request id, which dedupes a resend
 *   after a crash, and is cleared after the send is accepted.
 * - A waiter you reopened yourself meanwhile is not reopened again; it gets the message next.
 *
 * The waiter merges the fix itself: a single-dependency branch is cut from its blocker once and is
 * never moved by the server (`ensureWorktree`).
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import type { Logger } from "pino";
import { ThreadDocs } from "../thread-docs";
import type { ProjectedThread, ThreadProjection } from "../views/projection";
import { isBlockingDependency, isRetired } from "./derive-status";
import { doneWaiters, reopenInTx } from "./lifecycle";

type Projection = Pick<ThreadProjection, "thread" | "threads" | "forkGroup">;

/** The auto-start send (`StartSend`): a Build message enters the build queue. */
type Send = (input: {
  readonly threadId: string;
  readonly mode: ThreadMode;
  readonly requestId: string;
  readonly text: string;
}) => Promise<{ readonly kind: string }>;

/** Handles `thread`'s part of the cascade; true when it acted, so the pass skips the rest. */
export type RebaseStep = (thread: ProjectedThread) => Promise<boolean>;

/** The waiter's message once its blockers are fixed. */
export function rebaseText(blockers: readonly Pick<ThreadDoc, "title" | "build">[]): string {
  const named = blockers.map((doc) => {
    const branch = doc.build?.branch;
    return branch === undefined ? `"${doc.title}"` : `"${doc.title}" (${branch})`;
  });
  const merges = blockers.flatMap((doc) =>
    doc.build === undefined ? [] : [`git merge ${doc.build.branch}`],
  );
  return (
    `[Rebase on ${named.join(", ")}'s fix]\n\n` +
    "A thread you build on was reopened and fixed. Merge its fix into your branch" +
    (merges.length === 0 ? "" : ` (${merges.join("; ")})`) +
    ", check your work still passes, then finish as before."
  );
}

function live(doc: ThreadDoc): boolean {
  return !isRetired(doc) && !doc.archived;
}

export function createRebaseStep({
  harness,
  projection,
  send,
  log,
  context,
}: {
  harness: Harness;
  projection: Projection;
  send: Send;
  log: Logger;
  context: Context;
}): RebaseStep {
  const known = (id: string) => projection.thread(id);

  async function clear(thread: ProjectedThread): Promise<void> {
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, thread.id, thread.doc);
      delete row.rebaseOn;
      delete row.rebaseMessage;
    }, context);
  }

  /** Sends the stored message to an active waiter, then clears it. */
  async function deliver(thread: ProjectedThread): Promise<void> {
    const message = thread.doc.rebaseMessage;
    if (message === undefined || thread.doc.lifecycle !== "active") return;
    const sent = await send({ threadId: thread.id, mode: thread.doc.mode, ...message });
    if (sent.kind !== "accepted") {
      log.warn({ threadId: thread.id, result: sent }, "rebase message did not send");
      return;
    }
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, thread.id, thread.doc);
      if (row.rebaseMessage?.requestId === message.requestId) delete row.rebaseMessage;
    }, context);
  }

  /** Reopens a Done waiter whose blockers are all Done, and stores its message. */
  async function reopen(thread: ProjectedThread, blockers: readonly ProjectedThread[]) {
    const fixes = blockers.map((blocker) => blocker.doc.reopenRequestId ?? blocker.id);
    const requestId = `rebase:${thread.id}:${fixes.join(",")}`;
    const text = rebaseText(blockers.map((blocker) => blocker.doc));
    const located =
      thread.doc.forkGroupId === null ? undefined : projection.forkGroup(thread.doc.forkGroupId);
    const parent = located === undefined ? undefined : projection.thread(located.parentId);
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, thread.id, thread.doc);
      if (row.lifecycle === "completed") {
        if (parent === undefined) return;
        const outcome = await reopenInTx(tx, {
          threadId: thread.id,
          requestId,
          parentId: parent.conversationId,
          parentThreadId: parent.id,
          known,
          waiters: doneWaiters(projection.threads(), thread.id),
        });
        if (outcome.kind === "conflict") {
          log.warn({ threadId: thread.id, message: outcome.message }, "rebase reopen refused");
          return;
        }
      }
      delete row.rebaseOn;
      row.rebaseMessage = { requestId, text };
    }, context);
  }

  return async (thread) => {
    const { doc } = thread;
    if (doc.rebaseOn === undefined && doc.rebaseMessage === undefined) return false;
    if (!live(doc)) {
      await clear(thread);
      return true;
    }
    if (doc.rebaseOn === undefined) {
      await deliver(thread);
      return true;
    }
    const blockers = doc.rebaseOn.flatMap((id) => {
      const blocker = projection.thread(id);
      return blocker === undefined || isRetired(blocker.doc) ? [] : [blocker];
    });
    // FR-R3: wait until every reopened blocker is Done again.
    if (blockers.some((blocker) => isBlockingDependency(blocker.doc))) return false;
    if (blockers.length === 0) {
      await clear(thread);
      return true;
    }
    await reopen(thread, blockers);
    return true;
  };
}
