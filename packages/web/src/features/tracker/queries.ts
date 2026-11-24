import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { apiRequest } from "@/lib/api/client";
import { useActiveProjectId } from "@/features/projects/active-project";
import { useGraphSubscription } from "@/features/sync/sync-provider";

export const trackerQueryKey = ({
  projectId,
  rootId,
  archived,
}: {
  projectId: string | undefined;
  rootId: string | undefined;
  archived: boolean;
}) => ["tracker", { projectId: projectId ?? null, rootId: rootId ?? null, archived }] as const;

/**
 * `GET /tracker` for one root or every root of the active project (W11.1, FR-P4). The rows are server-computed (`waitsOn`,
 * short ids), so the query refetches whenever the graph topic for the same scope applies a
 * `graph.patch` (a status, title, tag or dependency change).
 */
export function useTrackerRows({ rootId, archived }: { rootId?: string; archived: boolean }) {
  const queryClient = useQueryClient();
  const projectId = useActiveProjectId();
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
    queryKey: trackerQueryKey({ projectId, rootId, archived }),
    queryFn: ({ signal }) =>
      apiRequest("tracker", {
        query: {
          ...(projectId === undefined ? {} : { projectId }),
          ...(rootId === undefined ? {} : { rootId }),
          ...(archived ? { archived: "true" } : {}),
        },
        signal,
      }),
    select: (data) => data.rows,
  });
}
