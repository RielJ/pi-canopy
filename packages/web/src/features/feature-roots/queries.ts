import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { GraphNode } from "@pi-canopy/shared/api/views";
import type { GraphSync } from "@/features/sync/graph-store";
import { toast } from "sonner";
import { rootsQueryKey } from "@/features/threads/queries";
import { apiRequest } from "@/lib/api/client";
import { useRequestId } from "@/lib/use-request-id";

/** Roots and threads carry the merge state and the node status: refetch both after an action. */
function useRefreshRoots() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["roots"] }),
      queryClient.invalidateQueries({ queryKey: ["threads"] }),
    ]);
}

/**
 * The roots list carries what no sync frame carries: a HEAD-led feature's done summary, written in
 * the HEAD's turn, and the feature's node progress, which gates Merge into base. So a change to
 * the root's graph node, a node added or removed, or a node's status changing refetches the roots.
 */
export function useRootsFollowRootNode(graph: GraphSync, rootId: string): void {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      graph.store.subscribe((next, prev) => {
        if (!rootsMayHaveChanged(next.nodes, prev.nodes, rootId)) return;
        void queryClient.invalidateQueries({ queryKey: ["roots"] });
      }),
    [graph, queryClient, rootId],
  );
}

/** True when the root's node changed, or a node's status kind or presence did. */
export function rootsMayHaveChanged(
  next: ReadonlyMap<string, GraphNode>,
  prev: ReadonlyMap<string, GraphNode>,
  rootId: string,
): boolean {
  if (next === prev) return false;
  if (next.get(rootId) !== prev.get(rootId)) return true;
  if (next.size !== prev.size) return true;
  for (const [id, node] of next) {
    const before = prev.get(id);
    if (before === undefined || before.status.kind !== node.status.kind) return true;
  }
  return false;
}

/**
 * Merge into base, Clean up and Keep for one feature root (FR-M3, FR-M4). Each submission sends a
 * `requestId`; resubmitting after a failure reuses it, and a new merge state gets a new one.
 */
export function useFeatureRootActions(rootId: string) {
  const refresh = useRefreshRoots();
  const mergeId = useRequestId();
  const cleanupId = useRequestId();
  const merge = useMutation({
    mutationFn: (mergeState: string) =>
      apiRequest("mergeFeature", {
        params: { id: rootId },
        body: {},
        requestId: mergeId({ rootId, mergeState }),
      }),
    onSuccess: refresh,
  });
  const cleanup = useMutation({
    mutationFn: (keep: boolean) =>
      apiRequest("cleanupFeature", {
        params: { id: rootId },
        body: { keep },
        requestId: cleanupId({ rootId, keep }),
      }),
    onSuccess: refresh,
  });
  const budgetId = useRequestId();
  /** Tree workflow K10: set the tree's spend budget; above the spend, a paused tree resumes. */
  const budget = useMutation({
    mutationFn: (usd: number) =>
      apiRequest("setTreeBudget", {
        params: { id: rootId },
        body: { usd },
        requestId: budgetId({ rootId, usd }),
      }),
    onSuccess: refresh,
  });
  return {
    merge,
    cleanup,
    budget,
    pending: merge.isPending || cleanup.isPending || budget.isPending,
  };
}

export type FeatureRootActions = ReturnType<typeof useFeatureRootActions>;

/** "I resolved it" on a node whose branch conflicted with the feature branch (FR-M2). */
export function useResolveIntegration(threadId: string) {
  const refresh = useRefreshRoots();
  const requestId = useRequestId();
  return useMutation({
    mutationFn: () =>
      apiRequest("resolveIntegration", {
        params: { id: threadId },
        body: {},
        requestId: requestId({ threadId }),
      }),
    onSuccess: () => {
      toast.success("Merged into the feature branch");
      return refresh();
    },
  });
}

/**
 * "Let agent resolve" (FR-M2): the node's agent resolves the conflict in the integration worktree;
 * when its run ends the server runs the "I resolved it" check.
 */
export function useAgentResolveIntegration(threadId: string) {
  const refresh = useRefreshRoots();
  const requestId = useRequestId();
  return useMutation({
    mutationFn: () =>
      apiRequest("agentResolveIntegration", {
        params: { id: threadId },
        body: {},
        requestId: requestId({ threadId, agent: true }),
      }),
    onSuccess: () => {
      toast.success("Agent started on the conflict");
      return refresh();
    },
  });
}

/** Every root of every project (`GET /roots` without `projectId`), for the AC-P1 redirect. */
export function useAllRoots({ enabled }: { enabled: boolean }) {
  return useQuery({
    enabled,
    queryKey: rootsQueryKey(undefined),
    queryFn: ({ signal }) => apiRequest("listRoots", { query: {}, signal }),
    select: (data) => data.roots,
  });
}
