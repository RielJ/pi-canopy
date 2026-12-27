import { useGraphSubscription } from "@/features/sync/sync-provider";
import { useRoots } from "@/features/threads/queries";
import { statusTone } from "@/features/threads/status-chip";
import type { Shell } from "@pi-canopy/shared/shells/shell";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import type { FeatureView } from "@pi-canopy/shared/grow/grow";
import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import throttle from "throttleit";

/** At most one refetch of the trees per this many ms while statuses keep changing. */
const TREES_REFETCH_MS = 1_000;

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
  useFreshTrees();
  return useMemo(() => {
    if (trees !== undefined) return doneSessionIds({ trees, threads, shells });
    // Without the trees nothing is known to be done, so every session stays in sight.
    return isError ? new Set<string>() : undefined;
  }, [trees, isError, threads, shells]);
}

/** No sync frame carries the merge state, so a thread whose status changed refetches the trees. */
function useFreshTrees(): void {
  const queryClient = useQueryClient();
  const graph = useGraphSubscription(undefined);
  useEffect(() => {
    const refetch = throttle(
      () => void queryClient.invalidateQueries({ queryKey: ["roots"] }),
      TREES_REFETCH_MS,
    );
    return graph.store.subscribe((next, prev) => {
      if (prev.loaded && hasNewStatus(next.nodes, prev.nodes)) refetch();
    });
  }, [graph, queryClient]);
}

function hasNewStatus(
  next: ReadonlyMap<string, TreeNode>,
  prev: ReadonlyMap<string, TreeNode>,
): boolean {
  if (next === prev) return false;
  if (next.size !== prev.size) return true;
  for (const [id, node] of next) {
    if (prev.get(id)?.status.kind !== node.status.kind) return true;
  }
  return false;
}
