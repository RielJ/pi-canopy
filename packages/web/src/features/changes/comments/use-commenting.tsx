import type { NumberedLine } from "../changes-model";
import type { LineNote } from "../file-diff";
import type { TreeChangesNode } from "@pi-canopy/shared/changes/changes";
import { ThreadIdSchema } from "@pi-canopy/shared/keys";
import { useRef, useState } from "react";
import { CommentCard } from "./comment-card";
import type { TargetNode } from "./comment-target";
import { targetOf, type PickedLines } from "./comments-model";
import { NewCommentCard, NewCommentSheet } from "./new-comment";
import { useReviewDraft } from "./use-review-draft";

type OpenComment = {
  /** The node whose file the lines were picked in. */
  readonly nodeId: string;
  readonly at: PickedLines;
  readonly suggestedTarget: string;
  /** What was written before the user picked these lines instead of others. */
  readonly initialText: string;
};

/**
 * Writing comments on the diff (pi-kit RV-4 to RV-8): the saved draft, the comment that is being
 * written, and both as notes for the file on screen.
 */
export function useCommenting({
  threadId,
  treeNodes,
  targets,
  isWide,
}: {
  threadId: string;
  /** What each node of a HEAD changed, to tell which one changed a line last. */
  treeNodes: readonly TreeChangesNode[];
  targets: readonly TargetNode[];
  isWide: boolean;
}) {
  const draft = useReviewDraft(threadId);
  const [open, setOpen] = useState<OpenComment>();
  /** What the open editor holds. Picking other lines takes it along. */
  const text = useRef("");
  const close = () => {
    text.current = "";
    setOpen(undefined);
  };
  const comments = draft.comments ?? [];

  const Editor = isWide ? NewCommentCard : NewCommentSheet;
  const editorKey =
    open === undefined ? "" : `${open.at.path}:${open.at.side}:${open.at.line}:${open.at.endLine}`;
  const editor =
    open === undefined ? null : (
      <Editor
        key={editorKey}
        at={open.at}
        suggestedTarget={open.suggestedTarget}
        nodes={targets}
        initialText={open.initialText}
        onTextChange={(next) => {
          text.current = next;
        }}
        onCancel={close}
        onAdd={(written) => {
          void draft.add({
            id: crypto.randomUUID(),
            ...open.at,
            text: written.text,
            targetThreadId: ThreadIdSchema.parse(written.targetThreadId),
          });
          close();
        }}
      />
    );

  /** What `FileDiff` needs to take and show the comments of one file. */
  function ofFile(nodeId: string, path: string) {
    const isOpenHere = open?.nodeId === nodeId && open.at.path === path;
    const notes: LineNote[] = comments
      .filter((comment) => comment.path === path)
      .map((comment) => ({
        key: comment.id,
        at: comment,
        content: <CommentCard comment={comment} nodes={targets} draft={draft} />,
      }));
    if (isOpenHere && isWide) {
      notes.push({ key: `new:${editorKey}`, at: open.at, content: editor });
    }
    return {
      notes,
      openAt: isOpenHere ? open.at : undefined,
      onPick:
        draft.comments === undefined
          ? undefined
          : (at: PickedLines, lines: readonly NumberedLine[]) =>
              setOpen({
                nodeId,
                at,
                suggestedTarget: targetOf({
                  at,
                  nodeId,
                  headId: threadId,
                  nodes: treeNodes,
                  lines,
                }),
                initialText: text.current,
              }),
    };
  }

  return { draft, comments, ofFile, sheet: isWide ? null : editor };
}
