import type { TreeTarget } from "@/features/tree-close/close-tree";
import type { ThreadFacts } from "@/features/chat/header/thread-facts";
import type { ForkGroupView } from "@pi-canopy/shared/cards/fork-group";
import { createContext, use } from "react";

/** A branch as the dialogs name it. */
export type BranchRef = { readonly id: string; readonly title: string };

/** The dialog a Thread action opens. Complete needs none; it starts at once. */
export type ActionDialog =
  /**
   * The Fork conversation dialog (W10.4), on its Multi-branch or Side quest tab. `anchor` is the
   * message forked from; none means the latest entry (W3).
   */
  | {
      readonly kind: "fork";
      readonly tab?: ForkTab;
      readonly anchor?: { readonly anchorKey: string; readonly text: string };
    }
  | { readonly kind: "addBranch"; readonly group: ForkGroupView }
  | { readonly kind: "drop"; readonly branch: BranchRef }
  | { readonly kind: "moveAfter"; readonly branch: BranchRef }
  | { readonly kind: "addBefore"; readonly branch: BranchRef; readonly parentId: string }
  | { readonly kind: "cancelFork"; readonly group: ForkGroupView }
  /** Move to its own worktree, for a session that works in the project folder. */
  | { readonly kind: "moveToWorktree"; readonly session: BranchRef }
  /** Close feature… / Close chat tree… (`POST /threads/:id/close-tree`). */
  | { readonly kind: "closeTree"; readonly target: TreeTarget };

export type ForkTab = "multiBranch" | "sideQuest";

/** What the Fork conversation dialog reads from the chat when it opens. */
export type ForkContext = {
  /** The parent as the thread list has it; undefined until the list loads. */
  readonly thread: ThreadFacts | undefined;
  /** "Branch n" for a Manual draft with no hint: one more than the open group's branches. */
  readonly nextBranchNumber: number;
  /** About how many tokens a fork at the anchor (or the latest entry) inherits, if known. */
  readonly inheritedTokens: (anchorKey: string | undefined) => number | undefined;
};

export type ThreadActions = {
  /** The thread the actions start from (the parent, for fork and side quest). */
  readonly threadId: string;
  readonly rootId: string;
  /**
   * Opens one of the action dialogs. `trigger`, the control that opened it, anchors a popover
   * dialog and gets focus back on close. Stable for the provider's lifetime.
   */
  readonly openDialog: (dialog: ActionDialog, trigger?: HTMLElement | null) => void;
};

export const ThreadActionsContext = createContext<ThreadActions | null>(null);

/** The chat's Thread actions, or null outside a `ThreadActionsProvider` (bare transcript tests). */
export function useThreadActions(): ThreadActions | null {
  return use(ThreadActionsContext);
}
