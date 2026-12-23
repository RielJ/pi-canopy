import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api/errors";
import type { DraftReviewComment } from "@pi-canopy/shared/review/review-comment";
import { MessageSquareTextIcon, SendIcon } from "lucide-react";
import { useState } from "react";
import { byTarget, commentCount } from "./comments-model";
import type { ReviewDraftState } from "./use-review-draft";

/** The comments that wait, and the buttons that send or discard all of them. */
export function CommentsBar({
  comments,
  draft: { save, send, discard },
  onSend,
}: {
  comments: readonly DraftReviewComment[];
  draft: ReviewDraftState;
  onSend: () => void;
}) {
  const [isDiscarding, setIsDiscarding] = useState(false);
  if (comments.length === 0) return null;
  const targets = byTarget(comments).length;
  const problem = send.isError
    ? `Couldn't send: ${errorMessage(send.error)}`
    : save.isError
      ? `Not saved yet: ${errorMessage(save.error)}`
      : undefined;
  return (
    <footer className="flex flex-col gap-1.5 border-t bg-card px-3 py-2 lg:px-4">
      {problem === undefined ? null : (
        <p role="alert" className="text-sm wrap-anywhere text-destructive">
          {problem}
        </p>
      )}
      <div className="flex items-center gap-2">
        <MessageSquareTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 truncate text-sm">
          {isDiscarding ? (
            "Discard every comment?"
          ) : (
            <>
              <span className="font-medium">{commentCount(comments)}</span>
              {targets < 2 ? null : (
                <span className="text-muted-foreground"> · to {targets} nodes</span>
              )}
            </>
          )}
        </p>
        {isDiscarding ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              // eslint-disable-next-line jsx-a11y/no-autofocus -- it replaces the button just pressed; Keep is the safe answer.
              autoFocus
              className="pointer-coarse:h-11"
              onClick={() => setIsDiscarding(false)}
            >
              Keep
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              className="pointer-coarse:h-11"
              onClick={() => void discard()}
            >
              Discard
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="pointer-coarse:h-11"
              disabled={send.isPending}
              onClick={() => setIsDiscarding(true)}
            >
              Discard
            </Button>
            <Button
              type="button"
              size="sm"
              className="pointer-coarse:h-11"
              disabled={send.isPending}
              onClick={onSend}
            >
              <SendIcon aria-hidden />
              {send.isPending ? "Sending…" : "Send"}
            </Button>
          </>
        )}
      </div>
    </footer>
  );
}
