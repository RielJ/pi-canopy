/**
 * Auto-start (FR-12a) and Start (W11.2, `POST /threads/:id/start`).
 *
 * - A thread starts by sending its brief as its first message with the request id
 *   `autostart:<threadId>`. Start and the watcher both go through {@link AutoStart.start}, which
 *   runs one start per thread at a time; a later call with the same key adds nothing (Durable
 *   returns the existing submission for a repeated `requestId`; the build queue keeps a
 *   `BuildRequests` member per request id). So a click and the watcher never both send.
 * - The watcher runs after every projection change and once at boot. A dependency's change can make
 *   another thread Ready, so each pass looks at every thread with `autoStart`, not only the one that
 *   changed. A thread with `autoStart` that is Ready and has a brief is started.
 * - `autoStart` is cleared in a commit after the send is accepted. A crash between the two leaves an
 *   active thread with `autoStart`; the next pass clears it, because only a draft can start.
 *   Archiving clears it in the PATCH commit; a thread the user started by hand loses it here too.
 * - A thread under an archived ancestor is held: it keeps `autoStart` and does not start, so
 *   unarchiving the ancestor brings the tree back as it was and the watcher starts it then.
 * - The same pass sends a reopened node its parent's feedback (thread-structure FR-R1,
 *   `judge.ts`): the newest verdict, with its request id, through the same send. The verdict is
 *   marked delivered after the send is accepted; a resend after a crash adds nothing.
 * - And it runs the reopen cascade (thread-structure FR-R3, `rebase-cascade.ts`): a Done waiter
 *   whose reopened blockers are Done again is reopened and sent the merge message.
 */
import { type TakeDigest, withDigest } from "@/features/journal/digest";
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { reopenStop, type ThreadDoc, type Verdict } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { threadAutoStart } from "@pi-canopy/shared/threads/thread-fields";
import type { Logger } from "pino";
import { ThreadDocs } from "../thread-docs";
import { nearestJudge } from "./judge";
import type { BranchService } from "../forks/branches";
import { type CheckMerge, createRebaseStep } from "./rebase-cascade";
import type { RippleRerun } from "./ripple-rerun";
import type { ProjectedThread, ThreadProjection } from "../views/projection";
import {
  closedTreeMessage,
  closedTreeOf,
  isArchivedInTree,
  waitingTreeMessage,
  waitingTreeOf,
} from "../views/views";

/** Request-id prefix of a node's auto-start input (tree metrics read it). */
export const AUTO_START_REQUEST_PREFIX = "autostart:";

/**
 * An auto-started node's first message. The brief itself lives only in `canopy_context`, which the
 * agent reads every request; repeating it here would send it twice (node context rec #1).
 */
export const AUTO_START_MESSAGE = "Start on your brief in canopy_context.";

/** Why Start, auto-start and a draft's first send refuse a thread under an archived ancestor. */
export const TREE_ARCHIVED = "The thread's tree is archived";

/** The idempotency key shared by Start and auto-start. */
export function autoStartRequestId(threadId: string): string {
  return `${AUTO_START_REQUEST_PREFIX}${threadId}`;
}

export type StartResult =
  | { readonly kind: "accepted" }
  | { readonly kind: "not_found" }
  | { readonly kind: "conflict"; readonly message: string };

/** Sends the first message: a build thread enters the build queue, others start a discuss run. */
export type StartSend = (input: {
  readonly threadId: string;
  readonly mode: ThreadMode;
  readonly requestId: string;
  readonly text: string;
}) => Promise<StartResult | { readonly kind: "waiting_on_sibling"; readonly message: string }>;

export type AutoStart = {
  /** Send `threadId`'s brief as its first message if it is Ready. Idempotent. */
  start(threadId: string): Promise<StartResult>;
  /** Resolves when the passes started so far have finished (tests). */
  settled(): Promise<void>;
  stop(): void;
};

/** True when the thread should lose `autoStart` without starting: it is no longer a live draft. */
function staleAutoStart(thread: ProjectedThread): boolean {
  const doc = thread.doc;
  return doc.deletedAt !== undefined || doc.lifecycle !== "draft" || doc.archived;
}

/** The newest verdict of a reopened node until its feedback is sent; undefined otherwise. */
export function pendingFeedback(doc: ThreadDoc): Verdict | undefined {
  const last = doc.verdicts?.at(-1);
  if (last === undefined || last.delivered === true || reopenStop(doc.verdicts) !== null) {
    return undefined;
  }
  const live = doc.lifecycle === "active" && doc.deletedAt === undefined && !doc.archived;
  return live ? last : undefined;
}

/** The node's next message after a reopen: the parent's verdict, then what to do. */
export function feedbackText(verdict: Verdict, judgeTitle: string): string {
  return (
    `[Reopened by "${judgeTitle}": ${verdict.tag}]\n\n${verdict.feedback}\n\n` +
    "Fix this on your branch, then finish as before."
  );
}

export function createAutoStart({
  harness,
  projection,
  send,
  log,
  context,
  branches,
  checkMerge,
  digest,
  ripple,
}: {
  harness: Harness;
  projection: ThreadProjection;
  send: StartSend;
  log: Logger;
  context: Context;
  /** FR-R4's fresh branches for the reopen cascade (`rebase-cascade.ts`). */
  branches?: Pick<BranchService, "addBranch"> | undefined;
  /** FR-R4's conflict check; `mergeConflicts` by default. */
  checkMerge?: CheckMerge | undefined;
  /** Tree workflow C3: the journal digest at the tail of reopen feedback. Absent: none. */
  digest?: TakeDigest | undefined;
  /** Tree workflow U5: reruns a Done waiter's gate before the cascade wakes it. */
  ripple?: RippleRerun | undefined;
}): AutoStart {
  const inFlight = new Map<string, Promise<StartResult>>();
  const delivering = new Set<string>();
  const rebase = createRebaseStep({
    harness,
    projection,
    send,
    log,
    context,
    branches,
    ripple,
    ...(checkMerge === undefined ? {} : { checkMerge }),
  });
  let stopped = false;
  let pass: Promise<void> = Promise.resolve();
  let passQueued = false;

  async function clearAutoStart(threadId: string): Promise<void> {
    const thread = projection.thread(threadId);
    if (thread === undefined || !threadAutoStart(thread.doc)) return;
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, threadId, thread.doc);
      if (row.autoStart !== undefined) delete row.autoStart;
    }, context);
  }

  async function startOnce(threadId: string): Promise<StartResult> {
    await projection.ready();
    const thread = projection.thread(threadId);
    if (thread === undefined || thread.doc.deletedAt !== undefined) return { kind: "not_found" };
    const waiting = waitingTreeOf(projection, thread);
    if (waiting !== undefined) {
      return { kind: "conflict", message: waitingTreeMessage(projection, waiting) };
    }
    if (projection.status(threadId)?.kind !== "ready") {
      return { kind: "conflict", message: "The thread is not Ready" };
    }
    const closed = closedTreeOf(projection, thread);
    if (closed !== undefined) return { kind: "conflict", message: closedTreeMessage(closed) };
    if (isArchivedInTree(projection, thread)) {
      return { kind: "conflict", message: TREE_ARCHIVED };
    }
    const brief = thread.doc.brief?.trim() ?? "";
    if (brief === "") return { kind: "conflict", message: "The thread has no brief" };
    const sent = await send({
      threadId,
      mode: thread.doc.mode,
      requestId: autoStartRequestId(threadId),
      text: AUTO_START_MESSAGE,
    });
    if (sent.kind === "waiting_on_sibling") return { kind: "conflict", message: sent.message };
    if (sent.kind !== "accepted") return sent;
    await clearAutoStart(threadId);
    log.info({ threadId }, "started the thread with its brief");
    return sent;
  }

  async function deliverOnce(thread: ProjectedThread, verdict: Verdict): Promise<void> {
    const judge = nearestJudge(thread, (id) => projection.thread(id));
    const tail = (await digest?.(thread.id)) ?? "";
    const sent = await send({
      threadId: thread.id,
      mode: thread.doc.mode,
      requestId: verdict.requestId,
      text: withDigest(feedbackText(verdict, judge?.doc.title ?? "your parent"), tail),
    });
    if (sent.kind !== "accepted") {
      log.warn({ threadId: thread.id, result: sent }, "reopen feedback did not send");
      return;
    }
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, thread.id, thread.doc);
      const mine = row.verdicts?.find((each) => each.requestId === verdict.requestId);
      if (mine !== undefined) mine.delivered = true;
    }, context);
  }

  /** One feedback send per node at a time, like `start`. */
  function deliver(thread: ProjectedThread, verdict: Verdict): Promise<void> {
    const key = `feedback:${thread.id}`;
    if (delivering.has(key)) return Promise.resolve();
    delivering.add(key);
    return deliverOnce(thread, verdict).finally(() => delivering.delete(key));
  }

  function start(threadId: string): Promise<StartResult> {
    const running = inFlight.get(threadId);
    if (running !== undefined) return running;
    const run = startOnce(threadId).finally(() => inFlight.delete(threadId));
    inFlight.set(threadId, run);
    return run;
  }

  async function check(): Promise<void> {
    for (const thread of projection.threads()) {
      if (stopped) return;
      // A closed tree is frozen: no feedback, cascade or auto-start until Reopen, and a tree that
      // waits for another (multi-tree Grow FR-W4) until it is released. `autoStart` stays set,
      // so its nodes start on the first pass after the release.
      if (closedTreeOf(projection, thread) !== undefined) continue;
      if (waitingTreeOf(projection, thread) !== undefined) continue;
      const feedback = pendingFeedback(thread.doc);
      if (feedback !== undefined) {
        try {
          await deliver(thread, feedback);
        } catch (err: unknown) {
          log.error({ err, threadId: thread.id }, "reopen feedback failed");
        }
        continue;
      }
      try {
        if (await rebase(thread)) continue;
      } catch (err: unknown) {
        log.error({ err, threadId: thread.id }, "reopen cascade failed");
        continue;
      }
      if (!threadAutoStart(thread.doc) || inFlight.has(thread.id)) continue;
      try {
        if (staleAutoStart(thread)) {
          await clearAutoStart(thread.id);
        } else if (
          projection.status(thread.id)?.kind === "ready" &&
          thread.doc.brief !== null &&
          !isArchivedInTree(projection, thread)
        ) {
          const result = await start(thread.id);
          if (result.kind !== "accepted") {
            log.warn({ threadId: thread.id, result }, "auto-start did not send");
          }
        }
      } catch (err: unknown) {
        log.error({ err, threadId: thread.id }, "auto-start failed");
      }
    }
  }

  /** One pass at a time; changes during a pass queue one more pass, not one per change. */
  function schedule(): void {
    if (stopped || passQueued) return;
    passQueued = true;
    pass = pass.then(async () => {
      passQueued = false;
      await projection.ready();
      await check();
    });
  }

  const unsubscribe = projection.subscribe(() => schedule());
  schedule();

  return {
    start,
    async settled() {
      await pass;
      await Promise.all(inFlight.values());
    },
    stop() {
      stopped = true;
      unsubscribe();
    },
  };
}
