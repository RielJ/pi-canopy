import { Button } from "@/components/ui/button";
import type { DraftReviewComment } from "@pi-canopy/shared/review/review-comment";
import { useState } from "react";
import { CommentEditor } from "./comment-editor";
import { CommentPlace, CommentQuote } from "./comment-place";
import { CommentTarget, type TargetNode } from "./comment-target";
import { placeName } from "./comments-model";
import type { ReviewDraftState } from "./use-review-draft";

/** A comment that waits to be sent: under its line in the diff, and in the list of comments. */
export function CommentCard({
  comment,
  nodes,
  draft,
  onJump,
}: {
  comment: DraftReviewComment;
  nodes: readonly TargetNode[];
  draft: Pick<ReviewDraftState, "edit" | "remove">;
  /** In the list: shows the lines in the diff. Its presence adds the quoted code. */
  onJump?: (() => void) | undefined;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const target = (
    <CommentTarget
      nodes={nodes}
      value={comment.targetThreadId}
      onChange={(id) => void draft.edit(comment.id, { targetThreadId: id })}
    />
  );
  return (
    <section
      aria-label={`Comment on ${placeName(comment)}`}
      className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3 font-sans text-sm"
    >
      <div className="flex min-w-0 items-center gap-2">
        {onJump === undefined ? (
          <CommentPlace at={comment} className="flex-1" />
        ) : (
          <button
            type="button"
            onClick={onJump}
            className="min-w-0 flex-1 rounded-sm text-left underline-offset-2 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11"
          >
            <CommentPlace at={comment} />
          </button>
        )}
        {isEditing ? null : (
          <span className="-my-1 flex shrink-0">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="pointer-coarse:h-11"
              onClick={() => setIsEditing(true)}
            >
              Edit
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-muted-foreground pointer-coarse:h-11"
              onClick={() => void draft.remove(comment.id)}
            >
              Delete
            </Button>
          </span>
        )}
      </div>
      {onJump === undefined ? null : <CommentQuote quote={comment.quote} />}
      {isEditing ? (
        <CommentEditor
          initialText={comment.text}
          saveLabel="Save"
          onCancel={() => setIsEditing(false)}
          onSave={(text) => {
            setIsEditing(false);
            void draft.edit(comment.id, { text });
          }}
        >
          {target}
        </CommentEditor>
      ) : (
        <>
          <p className="wrap-anywhere whitespace-pre-wrap">{comment.text}</p>
          {target}
        </>
      )}
    </section>
  );
}
