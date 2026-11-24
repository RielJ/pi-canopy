import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
  return { merge, cleanup, pending: merge.isPending || cleanup.isPending };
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
    onSuccess: refresh,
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
