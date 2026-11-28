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
 *
 * FR-R4: when merging a fix into the waiter's branch would conflict (`git merge-tree`), the waiter
 * is not repaired in place. A fresh branch with its brief and dependencies is cut from the fixed
 * blocker, and the old waiter is dropped with a link to it (`replaceInTx`).
 *
 * Tree workflow U5 (`ripple-rerun.ts`): in a feature tree, a waiter that is still Done gets its gate
 * rerun at the tree tip first. A pass clears the mark and sends nothing; a failure reopens it with
 * only the delta. The tree's own merge handles conflicts there, so FR-R4 does not apply.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import type { Logger } from "pino";
import { type MergeCheck, mergeConflicts } from "@/features/build/history";
import type { BranchService } from "../forks/branches";
import { ThreadDocs } from "../thread-docs";
import type { ProjectedThread, ThreadProjection } from "../views/projection";
import { isBlockingDependency, isRetired } from "./derive-status";
import { doneWaiters, reopenInTx, replaceInTx } from "./lifecycle";
import type { RippleRerun } from "./ripple-rerun";

/** Request-id prefix of the merge message a rebased waiter gets (tree metrics read it). */
export const REBASE_REQUEST_PREFIX = "rebase:";

type Projection = Pick<ThreadProjection, "thread" | "threads" | "forkGroup">;

/** The auto-start send (`StartSend`): a Build message enters the build queue. */
type Send = (input: {
  readonly threadId: string;
  readonly mode: ThreadMode;
  readonly requestId: string;
  readonly text: string;
}) => Promise<{ readonly kind: string }>;

/** Whether merging branch `theirs` into `ours` conflicts; `mergeConflicts` in production. */
export type CheckMerge = (input: {
  readonly repoPath: string;
  readonly ours: string;
  readonly theirs: string;
}) => Promise<MergeCheck>;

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

/**
 * The live blockers whose fix the waiter has to merge. U6: a blocker on the waiter's own chain
 * branch committed its fix onto that branch, so there is nothing to merge from it.
 */
function mergeableBlockers(
  projection: Projection,
  waiter: ThreadDoc,
  ids: readonly string[],
): ProjectedThread[] {
  const ownBranch = waiter.build?.branch;
  return ids.flatMap((id) => {
    const blocker = projection.thread(id);
    if (blocker === undefined || isRetired(blocker.doc)) return [];
    return ownBranch !== undefined && blocker.doc.build?.branch === ownBranch ? [] : [blocker];
  });
}

export function createRebaseStep({
  harness,
  projection,
  send,
  log,
  context,
  branches,
  checkMerge = (input) => mergeConflicts({ ...input, context }),
  ripple,
}: {
  harness: Harness;
  projection: Projection;
  send: Send;
  log: Logger;
  context: Context;
  /** Creates FR-R4's fresh branch; without it a conflicting waiter is reopened in place. */
  branches?: Pick<BranchService, "addBranch"> | undefined;
  checkMerge?: CheckMerge | undefined;
  /** U5: reruns a Done waiter's gate before it is woken. Without it every waiter is reopened. */
  ripple?: RippleRerun | undefined;
}): RebaseStep {
  const known = (id: string) => projection.thread(id);
  /** Waiters whose rerun is going; a later pass skips them instead of starting a second one. */
  const rerunning = new Set<string>();

  function parentOf(thread: ProjectedThread): ProjectedThread | undefined {
    const { forkGroupId } = thread.doc;
    const located = forkGroupId === null ? undefined : projection.forkGroup(forkGroupId);
    return located === undefined ? undefined : projection.thread(located.parentId);
  }

  /** FR-R4: the files a merge of the blockers' fixes into the waiter's branch would conflict on. */
  async function conflictsOf(
    thread: ProjectedThread,
    blockers: readonly ProjectedThread[],
  ): Promise<readonly string[]> {
    const repoPath = projection.thread(thread.doc.rootId)?.doc.repo?.path;
    const ours = thread.doc.build?.branch;
    if (repoPath === undefined || ours === undefined) return [];
    const paths: string[] = [];
    for (const blocker of blockers) {
      const theirs = blocker.doc.build?.branch;
      if (theirs === undefined) continue;
      const check = await checkMerge({ repoPath, ours, theirs });
      if (check.kind === "conflicts") paths.push(...check.paths);
      if (check.kind === "failed") {
        log.warn({ threadId: thread.id, message: check.message }, "rebase check failed");
      }
    }
    return [...new Set(paths)];
  }

  /** FR-R4: a fresh branch replaces the waiter; false when it could not be created. */
  async function replace(
    thread: ProjectedThread,
    fixes: string,
    paths: readonly string[],
  ): Promise<boolean> {
    const parent = parentOf(thread);
    if (branches === undefined || parent === undefined) return false;
    const { doc } = thread;
    const created = await branches.addBranch({
      parentId: parent.id,
      requestId: `replace:${thread.id}:${fixes}`,
      title: doc.title,
      brief: doc.brief ?? doc.title,
      mode: "build",
      dependsOn: doc.dependsOn.filter((id) => {
        const dep = projection.thread(id);
        return dep !== undefined && !isRetired(dep.doc);
      }),
      ...(doc.tags === undefined ? {} : { tags: doc.tags }),
      ...(doc.planId === undefined ? {} : { planId: doc.planId }),
    });
    if (created.kind !== "created" && created.kind !== "existing") {
      log.warn({ threadId: thread.id, result: created }, "rebase replacement not created");
      return false;
    }
    const dependents = projection
      .threads()
      .filter((other) => other.doc.dependsOn.includes(thread.id) && !isRetired(other.doc))
      .map((other) => other.id);
    await harness.commit(async (tx) => {
      await replaceInTx(tx, {
        known,
        oldId: thread.id,
        freshId: created.threadId,
        reason: `Merging the fix conflicted on ${paths.join(", ")}; replaced by a fresh branch`,
        dependents,
      });
    }, context);
    log.warn(
      { threadId: thread.id, freshId: created.threadId, paths },
      "rebase conflicted; waiter replaced by a fresh branch",
    );
    return true;
  }

  async function clear(thread: ProjectedThread): Promise<void> {
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, thread.id, thread.doc);
      delete row.rebaseOn;
      delete row.rebaseMessage;
    }, context);
  }

  /** U5: a passing rerun clears the mark it ran for; a newer reopen's mark stays. */
  async function settle(thread: ProjectedThread, ranFor: readonly string[]): Promise<void> {
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, thread.id, thread.doc);
      const marked = row.rebaseOn ?? [];
      if (marked.length === ranFor.length && marked.every((id) => ranFor.includes(id))) {
        delete row.rebaseOn;
      }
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

  /**
   * Reopens a Done waiter whose blockers are all Done, and stores its message. `delta`: U5's
   * message after a failed rerun, in place of the merge message and FR-R4's conflict check.
   */
  async function reopen(
    thread: ProjectedThread,
    blockers: readonly ProjectedThread[],
    delta?: string,
  ) {
    const fixes = blockers.map((blocker) => blocker.doc.reopenRequestId ?? blocker.id).join(",");
    if (delta === undefined) {
      const paths = await conflictsOf(thread, blockers);
      if (paths.length > 0 && (await replace(thread, fixes, paths))) return;
    }
    const requestId = `${REBASE_REQUEST_PREFIX}${thread.id}:${fixes}`;
    const text = delta ?? rebaseText(blockers.map((blocker) => blocker.doc));
    const parent = parentOf(thread);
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
    const blockers = mergeableBlockers(projection, doc, doc.rebaseOn);
    // FR-R3: wait until every reopened blocker is Done again.
    if (blockers.some((blocker) => isBlockingDependency(blocker.doc))) return false;
    if (blockers.length === 0) {
      await clear(thread);
      return true;
    }
    if (ripple !== undefined && doc.lifecycle === "completed") {
      if (rerunning.has(thread.id)) return true;
      rerunning.add(thread.id);
      try {
        const verdict = await ripple(thread, blockers);
        if (verdict.kind === "pass") {
          await settle(thread, doc.rebaseOn);
          log.info({ threadId: thread.id }, "ripple rerun passed; dependent stays Done");
          return true;
        }
        if (verdict.kind === "fail") {
          await reopen(thread, blockers, verdict.text);
          return true;
        }
      } finally {
        rerunning.delete(thread.id);
      }
    }
    await reopen(thread, blockers);
    return true;
  };
}
