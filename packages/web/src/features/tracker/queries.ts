import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { apiRequest } from "@/lib/api/client";
import { useGraphSubscription } from "@/features/sync/sync-provider";

export const trackerQueryKey = (rootId: string | undefined, archived: boolean) =>
  ["tracker", { rootId: rootId ?? null, archived }] as const;

/**
 * `GET /tracker` for one root or every root (W11.1). The rows are server-computed (`waitsOn`,
 * short ids), so the query refetches whenever the graph topic for the same scope applies a
 * `graph.patch` (a status, title, tag or dependency change).
 */
export function useTrackerRows({ rootId, archived }: { rootId?: string; archived: boolean }) {
  const queryClient = useQueryClient();
  const graph = useGraphSubscription(rootId);
  useEffect(
    () =>
      graph.store.subscribe((next, prev) => {
        if (next.nodes === prev.nodes && next.edges === prev.edges) return;
        void queryClient.invalidateQueries({ queryKey: ["tracker"] });
      }),
    [graph, queryClient],
  );
  return useQuery({
    queryKey: trackerQueryKey(rootId, archived),
    queryFn: ({ signal }) =>
      apiRequest("tracker", {
        query: {
          ...(rootId === undefined ? {} : { rootId }),
          ...(archived ? { archived: "true" } : {}),
        },
        signal,
      }),
    select: (data) => data.rows,
  });
}
