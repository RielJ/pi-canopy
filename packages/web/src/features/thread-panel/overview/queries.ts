import { apiRequest } from "@/lib/api/client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

/**
 * `GET /threads/:id/stats`. `activityAt` is the graph node's `lastActivityAt`: a new value means
 * the thread committed new entries, so the stats refetch, and the last numbers stay on screen
 * until the new ones arrive.
 */
export function useThreadStats({
  threadId,
  activityAt,
}: {
  threadId: string;
  activityAt: number | undefined;
}) {
  return useQuery({
    queryKey: ["threadStats", threadId, activityAt],
    queryFn: ({ signal }) => apiRequest("threadStats", { params: { id: threadId }, signal }),
    placeholderData: keepPreviousData,
  });
}
