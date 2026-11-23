import { useState, type ReactNode } from "react";
import { ThreadActionsContext, type ActionDialog, type ThreadActions } from "./actions-context";
import { CancelForkDialog, DropDialog } from "./confirm-dialogs";
import { AddBranchDialog, ForkDialog, SideQuestDialog } from "./create-branch-dialogs";

type DialogState = {
  readonly dialog: ActionDialog | null;
  readonly open: boolean;
  /** Bumped per open, so each opening starts a fresh form and request id. */
  readonly nonce: number;
};

/**
 * Owns the Thread action dialogs for one chat (W3, W4, W6). The context value never changes, so
 * transcript rows that read it (the message menu) never re-render for a dialog.
 */
export function ThreadActionsProvider({
  threadId,
  rootId,
  children,
}: {
  threadId: string;
  rootId: string;
  children: ReactNode;
}) {
  const [state, setState] = useState<DialogState>({ dialog: null, open: false, nonce: 0 });
  const [actions] = useState<ThreadActions>(() => ({
    threadId,
    rootId,
    openDialog: (dialog) =>
      setState((current) => ({ dialog, open: true, nonce: current.nonce + 1 })),
  }));
  // Closing keeps `dialog`, so its content stays mounted for the exit animation.
  const onOpenChange = (open: boolean) => setState((current) => ({ ...current, open }));

  return (
    <ThreadActionsContext value={actions}>
      {children}
      {state.dialog === null ? null : (
        <ActiveDialog
          key={state.nonce}
          dialog={state.dialog}
          open={state.open}
          onOpenChange={onOpenChange}
          threadId={threadId}
          rootId={rootId}
        />
      )}
    </ThreadActionsContext>
  );
}

function ActiveDialog({
  dialog,
  ...props
}: {
  dialog: ActionDialog;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  threadId: string;
  rootId: string;
}) {
  const open = { open: props.open, onOpenChange: props.onOpenChange };
  switch (dialog.kind) {
    case "fork":
      return <ForkDialog {...props} anchor={dialog.anchor} />;
    case "sideQuest":
      return <SideQuestDialog {...props} />;
    case "addBranch":
      return <AddBranchDialog {...props} group={dialog.group} />;
    case "drop":
      return <DropDialog {...open} branch={dialog.branch} />;
    case "cancelFork":
      return <CancelForkDialog {...open} group={dialog.group} />;
    default: {
      const exhaustive: never = dialog;
      return exhaustive;
    }
  }
}
