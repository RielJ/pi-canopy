import { useThreadSync } from "@/features/sync/sync-provider";
import type { DriverState, PendingCompletionView } from "@pi-canopy/shared/contract/grow/grow";
import type { ThreadHeader } from "@pi-canopy/shared/contract/threads/thread-header";
import type { ComposerState } from "@pi-canopy/shared/contract/transcript/composer";
import {
  defaultRunSettingsView,
  type RunSettingsView,
} from "@pi-canopy/shared/contract/settings/run-settings";
import { ThinkingLevelSchema } from "@/features/run-settings/thinking-level";
import { useMemo } from "react";
import { useStore } from "zustand";

/**
 * What the thread views read about one thread: its `thread.header`, the run settings from the
 * composer state, and the driver and its pending completion from `header.grow`.
 */
export type ThreadFacts = ThreadHeader & {
  readonly settings: RunSettingsView;
  readonly driver?: DriverState;
  readonly pendingCompletion?: PendingCompletionView;
};

/**
 * The contract names a thinking level by any string (each harness has its own); the pickers know
 * Pi's. A level they don't know reads as the model's default.
 */
function settingsOf(settings: ComposerState["settings"]): RunSettingsView {
  const level = ThinkingLevelSchema.safeParse(settings.thinkingLevel);
  return { ...settings, thinkingLevel: level.success ? level.data : null };
}

export function factsOf(
  header: ThreadHeader,
  composer: Pick<ComposerState, "settings"> | undefined,
): ThreadFacts {
  return {
    ...header,
    settings: composer === undefined ? defaultRunSettingsView() : settingsOf(composer.settings),
    ...(header.grow === undefined ? {} : { driver: header.grow.driver }),
    ...(header.grow?.pendingCompletion === undefined
      ? {}
      : { pendingCompletion: header.grow.pendingCompletion }),
  };
}

/**
 * The thread's facts from its sync store, or undefined until the first `thread.snapshot`.
 * Subscribes the thread's topic while mounted.
 */
export function useThreadFacts(threadId: string): ThreadFacts | undefined {
  const sync = useThreadSync(threadId);
  const header = useStore(sync.store, (state) => state.header);
  const composer = useStore(sync.store, (state) => state.composer);
  return useMemo(
    () => (header === undefined ? undefined : factsOf(header, composer)),
    [header, composer],
  );
}
