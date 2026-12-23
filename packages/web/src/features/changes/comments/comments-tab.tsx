import type { DraftReviewComment } from "@pi-canopy/shared/review/review-comment";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import { statusTone } from "@/features/threads/status-chip";
import { CommentCard } from "./comment-card";
import type { TargetNode } from "./comment-target";
import { byPlace, byTarget } from "./comments-model";
import type { ReviewDraftState } from "./use-review-draft";

/** When a node gets its comments. */
function arrival(status: ThreadStatus | undefined): string {
  if (status === undefined) return "not in this tree any more";
  return statusTone(status) === "running" ? "gets them when its turn ends" : "starts a new turn";
}

/** Every comment that waits to be sent, by the node it goes to. */
export function CommentsTab({
  comments,
  nodes,
  statusOf,
  draft,
  onJump,
}: {
  comments: readonly DraftReviewComment[];
  nodes: readonly TargetNode[];
  statusOf: (threadId: string) => ThreadStatus | undefined;
  draft: ReviewDraftState;
  onJump: (comment: DraftReviewComment) => void;
}) {
  if (comments.length === 0) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        No comments yet. Pick a line number in the diff, or drag over several.
      </p>
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      {byTarget(comments).map(([target, own]) => {
        const title = nodes.find(({ id }) => id === target)?.title ?? "Another node";
        return (
          <section
            key={target}
            aria-label={`Comments for ${title}`}
            className="flex flex-col gap-2"
          >
            <h3 className="flex min-w-0 items-baseline gap-2 text-sm font-medium">
              <span className="min-w-0 truncate" title={title}>
                {title}
              </span>
              <span className="shrink-0 text-xs font-normal text-muted-foreground">
                {arrival(statusOf(target))}
              </span>
            </h3>
            {own.toSorted(byPlace).map((comment) => (
              <CommentCard
                key={comment.id}
                comment={comment}
                nodes={nodes}
                draft={draft}
                onJump={() => onJump(comment)}
              />
            ))}
          </section>
        );
      })}
    </div>
  );
}
