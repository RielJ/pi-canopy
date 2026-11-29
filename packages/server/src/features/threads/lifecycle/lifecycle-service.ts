/**
 * The branch lifecycle endpoints and `write_summary` over `lifecycle.ts` (spec W6, FR-5, FR-9,
 * FR-16, FR-22):
 *
 * - `complete` without a summary starts the completion turn; with one, it completes the branch (or
 *   edits a Done branch's summary). Retrying with the same `requestId` changes nothing.
 * - `drop` and `cancelFork` commit first, then abort each dropped branch's run with
 *   `conversation.abort()` (FR-22). A retried request aborts again, which covers a crash between
 *   the commit and the abort; aborting an idle conversation does nothing.
 *
 * Handles are fetched before a commit: Harness reads inside the callback wait for the commit
 * holding the line (`ConversationHandle.submit(tx, …)`, `dist/harness/types.d.ts:870-878`).
 */
import type { Context } from "@earendil-works/chord/context";
import type {
  ConversationHandle,
  ConversationId,
  Harness,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  cancelGroupInTx,
  removeSubtreeInTx,
  doneWaiters,
  reopenInTx,
  completeInTx,
  treeDoneInTx,
  dropInTx,
  failCompletionInTx,
  type Known,
  type LifecycleDeps,
  type LifecycleOutcome,
  type ParentHandle,
  rollUpInTx,
  startCompletionInTx,
} from "./lifecycle";
import { withDigest } from "@/features/journal/digest";
import { NUDGE_REQUEST_PREFIX, STOP_NUDGE_TEXT } from "./stop-nudge";
import type { Note } from "@pi-canopy/shared/journal/journal";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { TakeDigest } from "@/features/journal/digest";
import { readNote } from "@/features/journal/journal-store";
import type { RollUpHandler } from "./roll-up-tool";
import { rollUpChildren, rollUpReady } from "./roll-up/server-roll-up";
import { serverRollUpText } from "./roll-up/roll-up-writer";
import { type AreaGate, areaReviewGate, type ReviewArea } from "./roll-up/area-review";
import type { ReopenChildHandler } from "./judge";
import { noteSummaryText } from "@pi-canopy/shared/journal/finish";
import { git } from "@/features/threads/repo";
import type { ThreadProjection } from "../views/projection";
import { ThreadDocs } from "../thread-docs";
import type { WriteSummaryHandler } from "../write-summary";

/** Request-id prefix of the server's completion turn after a build (tree metrics read it). */
export const AUTO_COMPLETE_REQUEST_PREFIX = "auto-complete:";

export type LifecycleResult =
  | LifecycleOutcome
  | { readonly kind: "not_found"; readonly message: string };

export type LifecycleService = {
  complete(input: {
    threadId: string;
    requestId: string;
    summary: string | undefined;
  }): Promise<LifecycleResult>;
  drop(input: { threadId: string; reason: string | null }): Promise<LifecycleResult>;
  cancelFork(input: { groupId: string }): Promise<LifecycleResult>;
  /**
   * Tree edits' `remove_node`: drop `threadId` and `below` (its unsettled descendants, parents
   * first) in one commit, then abort their runs. See `removeSubtreeInTx`.
   */
  removeSubtree(input: {
    threadId: string;
    reason: string;
    below: readonly string[];
  }): Promise<
    | { readonly kind: "changed"; readonly dropped: readonly string[] }
    | Exclude<LifecycleResult, { readonly kind: "changed" | "unchanged" }>
  >;
  /** Reopen a Done branch (W10.5); see `reopenInTx`. */
  reopen(input: { threadId: string; requestId: string }): Promise<LifecycleResult>;
  /**
   * Fail `threadId`'s completion turn `requestId` if its input settled without `write_summary`
   * (§12.3). Idempotent; does nothing for any other request.
   */
  failCompletion(input: { threadId: string; requestId: string }): Promise<LifecycleResult>;
  /**
   * Auto-complete (W10.3): start the completion turn of a branch whose latest build input settled
   * answered, once per launch. The launch's `requestId` is marked on `ThreadDoc.build` in the same
   * commit, so a replay or a restart changes nothing. Heads, failed and aborted builds (their input
   * settles `unanswered`) are left alone. The caller checks the effective setting.
   */
  autoComplete(input: { threadId: string }): Promise<LifecycleResult>;
  /**
   * Tree workflow K2: the one nudge of a Build node whose latest launch settled without `finish`.
   * Marks `build.nudgedFor` in the commit that submits it, so it is sent once per launch.
   */
  stopNudge(input: { threadId: string }): Promise<LifecycleResult>;
  /** `write_summary`'s handler. */
  writeSummary: WriteSummaryHandler;
  /**
   * Tree workflow K1b: `finish` sets Done once the gate passed and the node landed, through the
   * tool's own commit, with no completion turn. Same handler shape as `write_summary`.
   */
  finishDone: WriteSummaryHandler;
  rollUp: RollUpHandler;
  /**
   * Tree workflow K6: roll up a HEAD-led sub-head whose children all passed, with a summary the
   * server writes from their notes. Does nothing unless `rollUpReady` holds.
   */
  serverRollUp(input: { threadId: string }): Promise<LifecycleResult>;
};

/** Durable conversation ids are positive safe integers. */
function isConversationId(value: number): value is ConversationId {
  return Number.isSafeInteger(value) && value > 0;
}

const NO_THREAD: LifecycleResult = { kind: "not_found", message: "No such thread" };

/** Reads a conversation handle: the Harness outside a tool, the call's api inside one. */
type HandleSource = (id: ConversationHandle["id"]) => Promise<ConversationHandle | undefined>;

export function createLifecycleService({
  harness,
  projection,
  context,
  writeSummaryTool,
  rollUpTool,
  areaReview,
  digest,
  now = Date.now,
}: {
  harness: Harness;
  projection: ThreadProjection;
  context: Context;
  writeSummaryTool: ToolRegistration;
  rollUpTool?: ToolRegistration;
  /** K8b: the area review before a server roll-up. Absent: roll-ups go ahead unreviewed. */
  areaReview?: {
    readonly reviewer: () => ReviewArea | undefined;
    readonly judge: () => ReopenChildHandler;
  };
  /** C3: the journal digest at the tail of a completion prompt. Absent: no digest. */
  digest?: TakeDigest;
  now?: () => number;
}): LifecycleService {
  const known: Known = (id) => projection.thread(id);
  const treeOf = (rootId: string) =>
    projection.threads().filter(({ id, doc }) => doc.rootId === rootId && id !== rootId);
  const deps = (): LifecycleDeps => ({ known, writeSummaryTool, rollUpTool, treeOf, now: now() });
  const fromHarness: HandleSource = (id) => harness.conversation(id, context);
  const harnessCommit = (change: Parameters<Harness["commit"]>[0]) =>
    harness.commit(change, context);

  /** Sub-heads whose area review is in flight: a watcher tick during the model call waits. */
  const reviewing = new Set<string>();

  async function reviewArea(
    threadId: string,
    noteOf: (row: ThreadDoc) => Promise<Note | undefined>,
  ): Promise<AreaGate> {
    if (areaReview === undefined) return { kind: "proceed", review: undefined };
    if (reviewing.has(threadId)) return { kind: "wait" };
    reviewing.add(threadId);
    try {
      return await areaReviewGate(
        {
          view: projection,
          read: harness,
          context,
          noteText: async (row) => {
            const note = await noteOf(row);
            return note === undefined ? (row.summary ?? "(no note)") : noteSummaryText(note);
          },
          reviewer: areaReview.reviewer(),
          judge: areaReview.judge(),
          api: harness,
          record: async (review) => {
            await harness.commit(async (tx) => {
              const current = projection.thread(threadId)?.doc;
              if (current === undefined) return;
              const doc = await tx.doc(ThreadDocs, threadId, current);
              doc.areaReview = review;
            }, context);
          },
          run: git,
          now,
        },
        threadId,
      );
    } finally {
      reviewing.delete(threadId);
    }
  }

  function liveThread(threadId: string) {
    const thread = projection.thread(threadId);
    return thread === undefined || thread.doc.deletedAt !== undefined ? undefined : thread;
  }

  /** The conversation of the parent of `threadId`'s fork group; undefined when it has none. */
  async function parentOf(
    threadId: string,
    handles: HandleSource,
  ): Promise<ParentHandle | undefined> {
    const groupId = projection.thread(threadId)?.doc.forkGroupId ?? null;
    if (groupId === null) return undefined;
    const located = projection.forkGroup(groupId);
    const parent = located === undefined ? undefined : projection.thread(located.parentId);
    return parent === undefined ? undefined : handles(parent.conversationId);
  }

  /** The conversation of `threadId`'s root, which hears when its tree finished (FR-L6). */
  async function rootOf(
    threadId: string,
    handles: HandleSource,
  ): Promise<ParentHandle | undefined> {
    const rootId = projection.thread(threadId)?.doc.rootId;
    const root = rootId === undefined || rootId === threadId ? undefined : liveThread(rootId);
    return root === undefined ? undefined : handles(root.conversationId);
  }

  /** FR-L6: after `threadId` finished, tell its HEAD once the whole tree is finished. */
  async function tellRootIfTreeDone(
    threadId: string,
    commit: (change: Parameters<Harness["commit"]>[0]) => Promise<unknown>,
    handles: HandleSource,
  ): Promise<void> {
    const root = await rootOf(threadId, handles);
    if (root === undefined) return;
    await commit((tx) => treeDoneInTx(tx, { threadId, root, deps: deps() }));
  }

  async function abortConversation(id: number): Promise<void> {
    if (!isConversationId(id)) return;
    const conversation = await harness.conversation(id, context);
    await conversation?.abort(context);
  }

  async function abortRun(threadId: string): Promise<void> {
    const thread = projection.thread(threadId);
    if (thread === undefined) return;
    await abortConversation(thread.conversationId);
  }

  async function complete(
    threadId: string,
    summary: string,
    requireCompletion: boolean,
    commit: (change: Parameters<Harness["commit"]>[0]) => Promise<unknown>,
    handles: HandleSource,
  ): Promise<LifecycleResult> {
    if (liveThread(threadId) === undefined) return NO_THREAD;
    const parent = await parentOf(threadId, handles);
    // A box, not a `let`: TS cannot see the callback assign it, so it would narrow to "unchanged".
    const result: { outcome: LifecycleOutcome } = { outcome: { kind: "unchanged" } };
    await commit(async (tx) => {
      result.outcome = await completeInTx(tx, {
        threadId,
        parent,
        deps: deps(),
        summary,
        requireCompletion,
      });
    });
    if (result.outcome.kind === "changed") await tellRootIfTreeDone(threadId, commit, handles);
    return result.outcome;
  }

  return {
    async complete({ threadId, requestId, summary }) {
      if (summary !== undefined) {
        return complete(
          threadId,
          summary,
          false,
          (change) => harness.commit(change, context),
          fromHarness,
        );
      }
      const thread = liveThread(threadId);
      if (thread === undefined) return NO_THREAD;
      const branch = await harness.conversation(thread.conversationId, context);
      if (branch === undefined) return NO_THREAD;
      const text = (await digest?.(threadId)) ?? "";
      return harness.commit(
        (tx) =>
          startCompletionInTx(tx, { branch, threadId, requestId, deps: deps(), digest: text }),
        context,
      );
    },

    async drop({ threadId, reason }) {
      if (liveThread(threadId) === undefined) return NO_THREAD;
      const parent = await parentOf(threadId, fromHarness);
      const outcome = await harness.commit(
        (tx) => dropInTx(tx, { threadId, parent, deps: deps(), reason }),
        context,
      );
      if (outcome.kind !== "conflict") await abortRun(threadId);
      if (outcome.kind === "changed")
        await tellRootIfTreeDone(threadId, harnessCommit, fromHarness);
      return outcome;
    },

    async removeSubtree({ threadId, reason, below }) {
      if (liveThread(threadId) === undefined)
        return { kind: "not_found", message: "No such thread" };
      const parent = await parentOf(threadId, fromHarness);
      const outcome = await harness.commit(
        (tx) => removeSubtreeInTx(tx, { threadId, parent, deps: deps(), reason, below }),
        context,
      );
      if (outcome.kind === "conflict") return outcome;
      for (const writer of outcome.writers) await abortConversation(Number(writer));
      for (const id of outcome.dropped) await abortRun(id);
      if (outcome.dropped.length > 0)
        await tellRootIfTreeDone(threadId, harnessCommit, fromHarness);
      return { kind: "changed", dropped: outcome.dropped };
    },

    async cancelFork({ groupId }) {
      const located = projection.forkGroup(groupId);
      const parent = located === undefined ? undefined : liveThread(located.parentId);
      if (parent === undefined) return { kind: "not_found", message: "No such fork group" };
      const outcome = await harness.commit(
        (tx) =>
          cancelGroupInTx(tx, {
            parentId: parent.conversationId,
            parentThreadId: parent.id,
            groupId,
            known,
          }),
        context,
      );
      if (outcome.kind === "conflict") return outcome;
      if (outcome.kind === "changed" && outcome.splitWriterId !== null) {
        await abortConversation(Number(outcome.splitWriterId));
      }
      // A retry aborts again: the first attempt may have crashed between its commit and the aborts.
      const branchIds =
        outcome.kind === "changed" ? outcome.dropped : (located?.group.branchIds ?? []);
      for (const id of branchIds) {
        if (projection.thread(id)?.doc.lifecycle === "completed") continue;
        await abortRun(id);
      }
      return outcome.kind === "changed" ? { kind: "changed" } : outcome;
    },

    async reopen({ threadId, requestId }) {
      const thread = liveThread(threadId);
      const located =
        thread?.doc.forkGroupId == null ? undefined : projection.forkGroup(thread.doc.forkGroupId);
      const parent = located === undefined ? undefined : liveThread(located.parentId);
      if (parent === undefined) return NO_THREAD;
      return harness.commit(async (tx) => {
        const outcome = await reopenInTx(tx, {
          threadId,
          requestId,
          parentId: parent.conversationId,
          parentThreadId: parent.id,
          known,
          waiters: doneWaiters(projection.threads(), threadId),
        });
        // Thread-structure FR-R1: your Reopen takes the node over, so the parent's judging starts
        // again from zero. `thread` is live here; the reopen above read the same row.
        if (outcome.kind === "changed" && thread !== undefined) {
          const row = await tx.doc(ThreadDocs, threadId, thread.doc);
          delete row.verdicts;
        }
        return outcome;
      }, context);
    },

    async autoComplete({ threadId }) {
      const thread = liveThread(threadId);
      if (thread === undefined) return NO_THREAD;
      const branch = await harness.conversation(thread.conversationId, context);
      if (branch === undefined) return NO_THREAD;
      // C3: only a node that will get the completion prompt takes its digest.
      const { build } = thread.doc;
      const due = build?.requestId !== undefined && build.autoCompletedFor !== build.requestId;
      const text = due ? ((await digest?.(threadId)) ?? "") : "";
      return harness.commit(async (tx): Promise<LifecycleOutcome> => {
        const row = await tx.doc(ThreadDocs, threadId, thread.doc);
        const launch = row.build?.requestId;
        if (row.kind === "head" || row.build === undefined || launch === undefined) {
          return { kind: "unchanged" };
        }
        if (row.build.autoCompletedFor === launch) return { kind: "unchanged" };
        // K1b: finish already made it Done, so no completion turn.
        if (row.lifecycle !== "active") return { kind: "unchanged" };
        const settled = await tx.submissionByRequest(thread.conversationId, launch);
        if (settled?.status !== "done") return { kind: "unchanged" };
        // K2: after a nudge, the completion turn waits for the nudge's own run to end.
        if (row.build.nudgedFor === launch) {
          const nudge = await tx.submissionByRequest(
            thread.conversationId,
            `${NUDGE_REQUEST_PREFIX}${launch}`,
          );
          if (nudge?.status !== "done") return { kind: "unchanged" };
        }
        row.build.autoCompletedFor = launch;
        return startCompletionInTx(tx, {
          branch,
          threadId,
          requestId: `${AUTO_COMPLETE_REQUEST_PREFIX}${launch}`,
          deps: deps(),
          digest: text,
        });
      }, context);
    },

    async stopNudge({ threadId }) {
      const thread = liveThread(threadId);
      if (thread === undefined) return NO_THREAD;
      const branch = await harness.conversation(thread.conversationId, context);
      if (branch === undefined) return NO_THREAD;
      const launch = thread.doc.build?.requestId;
      const due =
        launch !== undefined &&
        thread.doc.build?.nudgedFor !== launch &&
        thread.doc.build?.finishedFor !== launch;
      const text = due ? ((await digest?.(threadId)) ?? "") : "";
      return harness.commit(async (tx): Promise<LifecycleOutcome> => {
        const row = await tx.doc(ThreadDocs, threadId, thread.doc);
        const build = row.build;
        const current = build?.requestId;
        if (
          row.kind === "head" ||
          row.lifecycle !== "active" ||
          build === undefined ||
          current === undefined
        ) {
          return { kind: "unchanged" };
        }
        if (build.nudgedFor === current || build.finishedFor === current) {
          return { kind: "unchanged" };
        }
        const settled = await tx.submissionByRequest(thread.conversationId, current);
        if (settled?.status !== "done") return { kind: "unchanged" };
        build.nudgedFor = current;
        await branch.submit(tx, {
          type: "input",
          content: withDigest(STOP_NUDGE_TEXT, text),
          requestId: `${NUDGE_REQUEST_PREFIX}${current}`,
        });
        return { kind: "changed" };
      }, context);
    },

    async failCompletion({ threadId, requestId }) {
      const thread = projection.thread(threadId);
      if (thread === undefined) return NO_THREAD;
      return harness.commit((tx) => failCompletionInTx(tx, { thread, requestId, known }), context);
    },

    async rollUp({ threadId, summary, api }) {
      if (liveThread(threadId) === undefined) return { ok: false, message: "No such thread" };
      const handles: HandleSource = (id) => api.conversation(id, context);
      const parent = await parentOf(threadId, handles);
      const outcome = await api.commit(
        (tx): Promise<LifecycleOutcome> =>
          rollUpInTx(tx, { threadId, parent, deps: deps(), summary }),
        context,
      );
      if (outcome.kind === "changed") {
        await tellRootIfTreeDone(threadId, (change) => api.commit(change, context), handles);
      }
      return outcome.kind === "conflict" ? { ok: false, message: outcome.message } : { ok: true };
    },

    async serverRollUp({ threadId }) {
      const thread = liveThread(threadId);
      if (thread === undefined) return NO_THREAD;
      if (!rollUpReady(projection, threadId)) return { kind: "unchanged" };
      const noteOf = (row: ThreadDoc): Promise<Note | undefined> => readNote(harness, row, context);
      const area = await reviewArea(threadId, noteOf);
      if (area.kind === "wait" || !rollUpReady(projection, threadId)) return { kind: "unchanged" };
      const children = await rollUpChildren(projection, threadId, noteOf);
      const summary = serverRollUpText({
        title: thread.doc.title,
        children,
        review: area.review,
      });
      const parent = await parentOf(threadId, fromHarness);
      const outcome = await harness.commit(
        (tx) => rollUpInTx(tx, { threadId, parent, deps: deps(), summary, by: "server" }),
        context,
      );
      if (outcome.kind === "changed") {
        await tellRootIfTreeDone(threadId, harnessCommit, fromHarness);
      }
      return outcome;
    },

    async finishDone({ threadId, summary, api }) {
      const result = await complete(
        threadId,
        summary,
        false,
        (change) => api.commit(change, context),
        (id) => api.conversation(id, context),
      );
      return result.kind === "changed" || result.kind === "unchanged"
        ? { ok: true }
        : { ok: false, message: result.message };
    },

    async writeSummary({ threadId, summary, api }) {
      const result = await complete(
        threadId,
        summary,
        true,
        (change) => api.commit(change, context),
        (id) => api.conversation(id, context),
      );
      switch (result.kind) {
        case "changed":
        case "unchanged":
          return { ok: true };
        case "conflict":
        case "not_found":
          return { ok: false, message: result.message };
        default: {
          const exhaustive: never = result;
          return exhaustive;
        }
      }
    },
  };
}
