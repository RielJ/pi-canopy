import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import { useRef, useState, type ReactNode } from "react";
import {
  ThreadActionsContext,
  type ActionDialog,
  type ForkContext,
  type ThreadActions,
} from "./actions-context";
import { CancelForkDialog, DropDialog, MoveToWorktreeDialog } from "./confirm-dialogs";
import { AddBranchDialog } from "./create-branch-dialogs";
import { ForkConversationDialog } from "./fork-dialog";
import { MoveAfterDialog } from "./move-dialog";
import { CloseTreeDialog } from "@/features/tree-close/close-tree-dialog";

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
  fork,
  children,
}: {
  threadId: string;
  rootId: string;
  fork: ForkContext;
  children: ReactNode;
}) {
  const [state, setState] = useState<DialogState>({ dialog: null, open: false, nonce: 0 });
  const returnTo = useRef<HTMLElement | null>(null);
  const [actions] = useState<ThreadActions>(() => ({
    threadId,
    rootId,
    openDialog: (dialog, trigger = null) => {
      returnTo.current = trigger;
      setState((current) => ({ dialog, open: true, nonce: current.nonce + 1 }));
    },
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
          fork={fork}
          returnTo={returnTo}
        />
      )}
    </ThreadActionsContext>
  );
}

function ActiveDialog({
  dialog,
  fork,
  returnTo,
  ...props
}: {
  dialog: ActionDialog;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  threadId: string;
  rootId: string;
  fork: ForkContext;
  returnTo: { readonly current: HTMLElement | null };
}) {
  const open = { open: props.open, onOpenChange: props.onOpenChange };
  switch (dialog.kind) {
    case "fork":
      return (
        <ForkConversationDialog
          {...props}
          returnTo={returnTo}
          context={fork}
          tab={dialog.tab ?? "multiBranch"}
          anchor={dialog.anchor}
        />
      );
    case "addBranch":
      return (
        <AddBranchDialog
          {...props}
          spot={{
            group: dialog.group,
            parentExecution:
              fork.thread?.settings.buildExecution ?? defaultRunSettingsView().buildExecution,
          }}
        />
      );
    case "drop":
      return <DropDialog {...open} rootId={props.rootId} branch={dialog.branch} />;
    case "moveAfter":
      return <MoveAfterDialog {...open} rootId={props.rootId} branch={dialog.branch} />;
    case "addBefore":
      return (
        <AddBranchDialog
          {...open}
          threadId={dialog.parentId}
          rootId={props.rootId}
          spot={{ before: dialog.branch }}
        />
      );
    case "cancelFork":
      return <CancelForkDialog {...open} group={dialog.group} />;
    case "moveToWorktree":
      return <MoveToWorktreeDialog {...open} session={dialog.session} />;
    case "closeTree":
      return <CloseTreeDialog {...open} target={dialog.target} />;
    default: {
      const exhaustive: never = dialog;
      return exhaustive;
    }
  }
}
