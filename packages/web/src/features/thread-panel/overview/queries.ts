import { contractRequest } from "@/lib/api/client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

/**
 * `GET /threads/:id/overview`. `activityAt` is the graph node's `lastActivityAt`: a new value means
 * the thread committed new entries, so the stats refetch, and the last numbers stay on screen
 * until the new ones arrive.
 */
export function useThreadOverview({
  threadId,
  activityAt,
}: {
  threadId: string;
  activityAt: number | undefined;
}) {
  return useQuery({
    queryKey: ["overview", threadId, activityAt],
    queryFn: ({ signal }) => contractRequest("overview", { params: { id: threadId }, signal }),
    placeholderData: keepPreviousData,
  });
}
