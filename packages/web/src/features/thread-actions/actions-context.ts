import type { ForkGroupView } from "@pi-canopy/shared";
import { createContext, use } from "react";

/** A branch as the dialogs name it. */
export type BranchRef = { readonly id: string; readonly title: string };

/** The dialog a Thread action opens. Complete needs none; it starts at once. */
export type ActionDialog =
  /** `anchor` is the message forked from; none means the latest entry (W3). */
  | {
      readonly kind: "fork";
      readonly anchor?: { readonly entryId: string; readonly text: string };
    }
  | { readonly kind: "sideQuest" }
  | { readonly kind: "addBranch"; readonly group: ForkGroupView }
  | { readonly kind: "drop"; readonly branch: BranchRef }
  | { readonly kind: "cancelFork"; readonly group: ForkGroupView };

export type ThreadActions = {
  /** The thread the actions start from (the parent, for fork and side quest). */
  readonly threadId: string;
  readonly rootId: string;
  /** Opens one of the action dialogs. Stable for the provider's lifetime. */
  readonly openDialog: (dialog: ActionDialog) => void;
};

export const ThreadActionsContext = createContext<ThreadActions | null>(null);

/** The chat's Thread actions, or null outside a `ThreadActionsProvider` (bare transcript tests). */
export function useThreadActions(): ThreadActions | null {
  return use(ThreadActionsContext);
}
