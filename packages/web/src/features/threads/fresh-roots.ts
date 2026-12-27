import { useGraphSubscription } from "@/features/sync/sync-provider";
import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import throttle from "throttleit";

/** At most one refetch of the trees per this many ms while statuses keep changing. */
const TREES_REFETCH_MS = 1_000;

/**
 * No sync frame carries a tree's merge state or the session that started it, so a thread that is new
 * or whose status changed refetches the trees.
 */
export function useFreshRoots(): void {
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
