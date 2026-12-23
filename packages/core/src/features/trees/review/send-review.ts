/**
 * Sends a review draft: one message per node its comments go to (pi-kit RV-6, RV-8, RV-9).
 *
 * The messages go through the outbox, so a running node gets its batch as its next turn and a node
 * that cannot be reached gets it later. They are posted in the transaction that clears the draft:
 * either every node gets its comments, or none does and the draft stays.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { type SendReviewResponse, SendReviewResponseSchema } from "@pi-canopy/shared/review/review";
import type { DraftReviewComment } from "@pi-canopy/shared/review/review-comment";
import { ApiRouteError } from "@/app/errors";
import { conflict } from "../cards/answer-card";
import type { ChildNotes } from "../children/child-notes";
import { isAwaited } from "../children/child-state";
import { reactivate } from "../children/reactivate";
import type { ChildScheduler } from "../children/scheduler";
import type { RequestReplays } from "../create/request-replays";
import { runnable, threadOf } from "../messages/runnable";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { WorktreeCleanup } from "../worktrees/cleanup";
import type { ReviewDrafts } from "./review-drafts";
import { reviewText } from "./review-text";

export type SendReview = (threadId: ThreadId, requestId: string) => Promise<SendReviewResponse>;

export function createSendReview({
  records,
  drafts,
  replays,
  outbox,
  scheduler,
  notes,
  cleanup,
}: {
  records: ThreadRecords;
  drafts: ReviewDrafts;
  replays: RequestReplays;
  outbox: Pick<NodeOutbox, "between" | "post">;
  scheduler: Pick<ChildScheduler, "kick" | "wentQuiet">;
  notes: Pick<ChildNotes, "clear">;
  cleanup: Pick<WorktreeCleanup, "whileIdle">;
}): SendReview {
  /** A node of the reviewed tree that has work to comment on. The error names it. */
  function targetOf(reviewed: ThreadRecord, id: ThreadId): ThreadRecord {
    const target = records.getThread(id);
    if (target === undefined || target.treeId !== reviewed.treeId) {
      throw conflict(`No node ${id} in this tree. Send its comments to another node.`);
    }
    if (target.lifecycle === "draft") {
      throw conflict(`"${target.title}" has not started yet. Send its comments to another node.`);
    }
    try {
      return runnable(records, id);
    } catch (error) {
      if (!(error instanceof ApiRouteError)) throw error;
      throw conflict(`"${target.title}" cannot get comments: ${error.message}`);
    }
  }

  async function post(threadId: ThreadId, requestId: string): Promise<SendReviewResponse> {
    const route = `sendReview:${threadId}`;
    const saved = replays.find({ route, requestId, schema: SendReviewResponseSchema });
    if (saved !== undefined) return saved;
    const reviewed = threadOf(records, threadId);
    const { comments } = drafts.get(threadId);
    if (comments.length === 0) throw conflict("There are no comments to send.");
    const byNode = new Map<ThreadId, DraftReviewComment[]>();
    for (const comment of comments) {
      const { targetThreadId: id } = comment;
      byNode.set(id, [...(byNode.get(id) ?? []), comment]);
    }
    const targets = [...byNode.keys()].map((id) => targetOf(reviewed, id));
    const undo: (() => void)[] = [];
    try {
      for (const { id } of targets) {
        if (records.getThread(id)?.lifecycle !== "completed") continue;
        undo.unshift(await reactivate({ records, notes, cleanup }, id));
      }
      return records.batch(() => {
        // Again: a node can be dropped while another one's cleanup ends.
        for (const { id } of targets) targetOf(reviewed, id);
        const response: SendReviewResponse = {
          batches: [...byNode].map(([id, own]) => ({ threadId: id, commentCount: own.length })),
        };
        for (const [id, own] of byNode) {
          const target = records.getThread(id);
          const mustReport = target !== undefined && isAwaited(target);
          const text = reviewText(own, { mustReport });
          outbox.post({ key: `review:${requestId}:${id}`, threadId: id, text });
        }
        // A comment written while this ran is not in the messages, so it stays.
        const sent = new Set(comments.map((comment) => JSON.stringify(comment)));
        drafts.put(
          threadId,
          drafts.get(threadId).comments.filter((comment) => !sent.has(JSON.stringify(comment))),
        );
        replays.save({ route, requestId, response });
        return response;
      });
    } catch (error) {
      for (const each of undo) each();
      for (const { id } of targets) scheduler.wentQuiet(id);
      throw error;
    }
  }

  return async (threadId, requestId) => {
    const { treeId } = threadOf(records, threadId);
    const response = await outbox.between(treeId, () => post(threadId, requestId));
    scheduler.kick(treeId);
    return response;
  };
}
