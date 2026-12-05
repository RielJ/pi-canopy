import { apiErrorCode } from "@/lib/api/errors";
import { apiRequest } from "@/lib/api/client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

/**
 * `GET /threads/:id/diff`: the thread's changes against its start point. A thread with no build
 * yet answers 409, read as an empty patch. `activityAt` refetches it after each turn (SP-17).
 */
export function useThreadDiff({
  threadId,
  activityAt,
}: {
  threadId: string;
  activityAt: number | undefined;
}) {
  return useQuery({
    queryKey: ["threadDiff", threadId, activityAt],
    queryFn: async ({ signal }) => {
      try {
        return (await apiRequest("diff", { params: { id: threadId }, signal })).patch;
      } catch (error) {
        if (apiErrorCode(error) === "conflict") return "";
        throw error;
      }
    },
    placeholderData: keepPreviousData,
  });
}
