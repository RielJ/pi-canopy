import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useState } from "react";
import { CommentEditor } from "./comment-editor";
import { CommentPlace, CommentQuote } from "./comment-place";
import { CommentTarget, type TargetNode } from "./comment-target";
import type { PickedLines } from "./comments-model";

type NewCommentProps = {
  at: PickedLines;
  /** The node that changed the lines. The user can pick another one. */
  suggestedTarget: string;
  nodes: readonly TargetNode[];
  /** Text written before the user picked other lines. */
  initialText: string;
  onTextChange: (text: string) => void;
  onAdd: (comment: { text: string; targetThreadId: string }) => void;
  onCancel: () => void;
};

function Fields({
  at,
  suggestedTarget,
  nodes,
  initialText,
  onTextChange,
  onAdd,
  onCancel,
}: NewCommentProps) {
  const [picked, setPicked] = useState<string>();
  const targetThreadId = picked ?? suggestedTarget;
  return (
    <>
      {at.changedInTurn === undefined ? null : (
        <p className="text-xs text-muted-foreground">
          Turn {at.changedInTurn} changed this. The comment stays on these lines and goes out with
          their code.
        </p>
      )}
      <CommentEditor
        initialText={initialText}
        saveLabel="Add comment"
        onTextChange={onTextChange}
        onCancel={onCancel}
        onSave={(text) => onAdd({ text, targetThreadId })}
      >
        <CommentTarget nodes={nodes} value={targetThreadId} onChange={setPicked} />
      </CommentEditor>
    </>
  );
}

/** Under the picked lines. */
export function NewCommentCard(props: NewCommentProps) {
  return (
    <section
      aria-label="New comment"
      className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3 font-sans text-sm"
    >
      <CommentPlace at={props.at} />
      {props.at.endLine === undefined ? null : <CommentQuote quote={props.at.quote} />}
      <Fields {...props} />
    </section>
  );
}

/** On a phone: over the keyboard, with the lines it hides. */
export function NewCommentSheet(props: NewCommentProps) {
  return (
    <Sheet open onOpenChange={(open) => (open ? undefined : props.onCancel())}>
      <SheetContent
        side="bottom"
        className="max-h-[85dvh] gap-0 overflow-y-auto overscroll-contain rounded-t-xl pb-[env(safe-area-inset-bottom,0px)] [&_[data-slot=sheet-close]]:size-11"
      >
        <SheetHeader className="pr-14">
          <SheetTitle>New comment</SheetTitle>
          <SheetDescription className="sr-only">On the lines you picked</SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-2 px-4 pb-4 text-sm">
          <CommentPlace at={props.at} />
          <CommentQuote quote={props.at.quote} />
          <Fields {...props} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
