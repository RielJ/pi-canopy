import { createContext, useContext } from "react";

/** What the composer lends its slots: ▷ Build (W7.1) sends the draft, so the composer owns it. */
export type ComposerActions = {
  /** Sends the draft (or `Start.` when it is empty) in build mode. */
  readonly build: () => void;
  /** A send is in flight: Build waits. */
  readonly sending: boolean;
  /** The send in flight is a Build. */
  readonly building: boolean;
  /** The thread's build waits for a worktree (W7.2): Build hides, the queued bubble's Cancel acts. */
  readonly queued: boolean;
};

/** Provided by the composer around its toolbar; `null` outside one. */
export const ComposerActionsContext = createContext<ComposerActions | null>(null);

export function useComposerActions(): ComposerActions | null {
  return useContext(ComposerActionsContext);
}
