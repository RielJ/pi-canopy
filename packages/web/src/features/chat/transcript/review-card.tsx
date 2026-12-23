import { CommentPlace, CommentQuote } from "@/features/changes/comments/comment-place";
import { commentCount } from "@/features/changes/comments/comments-model";
import type { ReviewBatchRow } from "@pi-canopy/shared/transcript/transcript-rows";
import { MessageSquareTextIcon } from "lucide-react";

/** The review comments the user sent to this node in one message (pi-kit RV-7). */
export function ReviewCard({ comments }: Pick<ReviewBatchRow, "comments">) {
  const summary = commentCount(comments);
  return (
    <section
      data-role="review"
      aria-label={`Your review: ${summary}`}
      className="rounded-xl border bg-card text-sm"
    >
      <h3 className="flex items-center gap-2 border-b px-3 py-2 font-medium sm:px-4">
        <MessageSquareTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        Review · {summary}
      </h3>
      <ul className="divide-y">
        {comments.map((comment, index) => (
          <li key={index} className="flex min-w-0 flex-col gap-2 px-3 py-3 sm:px-4">
            <CommentPlace at={comment} />
            <CommentQuote quote={comment.quote} />
            <p className="wrap-anywhere whitespace-pre-wrap">{comment.text}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
