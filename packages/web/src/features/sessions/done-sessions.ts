import { useFreshRoots } from "@/features/threads/fresh-roots";
import { useRoots } from "@/features/threads/queries";
import { statusTone } from "@/features/threads/status-chip";
import type { Shell } from "@pi-canopy/shared/shells/shell";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import type { FeatureView } from "@pi-canopy/shared/grow/grow";
import { useMemo } from "react";

const NO_THREADS: readonly ChatRow[] = [];
const NO_SHELLS: readonly Shell[] = [];

type MergeFields = {
  readonly id: string;
  readonly feature?: Pick<FeatureView, "mergeState">;
};

/**
 * The sessions with nothing left to do: merged into the base branch, with no agent working or
 * waiting for the user and no shell running something. New commits after the merge make a session
 * active again, because the server then no longer calls it merged.
 */
export function doneSessionIds({
  trees,
  threads,
  shells,
}: {
  trees: readonly MergeFields[];
  threads: readonly ChatRow[];
  shells: readonly Shell[];
}): ReadonlySet<string> {
  const done = new Set(
    trees.flatMap(({ id, feature }) => (feature?.mergeState === "merged" ? [id] : [])),
  );
  const running = new Set(
    shells.flatMap(({ threadId, state }) => (state.kind === "running" ? [threadId] : [])),
  );
  for (const thread of threads) {
    if (isBusy(thread) || running.has(thread.id)) done.delete(thread.rootId);
  }
  return done;
}

function isBusy(thread: ChatRow): boolean {
  const tone = statusTone(thread.status);
  return thread.sleep === "waking" || tone === "running" || tone === "attention";
}

/** The active project's done sessions; undefined until the trees are loaded. */
export function useDoneSessions(
  threads: readonly ChatRow[] = NO_THREADS,
  shells: readonly Shell[] = NO_SHELLS,
): ReadonlySet<string> | undefined {
  const { data: trees, isError } = useRoots();
  useFreshRoots();
  return useMemo(() => {
    if (trees !== undefined) return doneSessionIds({ trees, threads, shells });
    // Without the trees nothing is known to be done, so every session stays in sight.
    return isError ? new Set<string>() : undefined;
  }, [trees, isError, threads, shells]);
}
