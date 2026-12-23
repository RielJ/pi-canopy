/** The review comments the user has written on a node's Changes view and not sent yet (RV-5). */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ReviewDraft } from "@pi-canopy/shared/review/review";
import {
  type DraftReviewComment,
  DraftReviewCommentSchema,
} from "@pi-canopy/shared/review/review-comment";
import { z } from "zod";
import type { Store } from "@/features/store/store";

const RowSchema = z.object({ comments: z.string(), updated_at: z.number() });

export interface ReviewDrafts {
  get(threadId: ThreadId): ReviewDraft;
  /** Replaces the whole draft; without comments there is none. */
  put(threadId: ThreadId, comments: readonly DraftReviewComment[]): ReviewDraft;
}

export function createReviewDrafts({
  store,
  now = Date.now,
}: {
  store: Pick<Store, "db">;
  now?: () => number;
}): ReviewDrafts {
  const { db } = store;
  function get(threadId: ThreadId): ReviewDraft {
    const found = db
      .prepare("SELECT comments, updated_at FROM review_drafts WHERE thread_id = ?")
      .get(threadId);
    if (found === undefined) return { comments: [], updatedAt: null };
    const row = RowSchema.parse(found);
    const comments: unknown = JSON.parse(row.comments);
    return {
      comments: z.array(DraftReviewCommentSchema).parse(comments),
      updatedAt: row.updated_at,
    };
  }
  return {
    get,
    put(threadId, comments) {
      if (comments.length === 0) {
        db.prepare("DELETE FROM review_drafts WHERE thread_id = ?").run(threadId);
      } else {
        db.prepare(
          `INSERT INTO review_drafts (thread_id, comments, updated_at) VALUES (?, ?, ?)
             ON CONFLICT (thread_id) DO UPDATE
             SET comments = excluded.comments, updated_at = excluded.updated_at`,
        ).run(threadId, JSON.stringify(comments), now());
      }
      return get(threadId);
    },
  };
}
