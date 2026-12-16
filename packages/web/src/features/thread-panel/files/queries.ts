import { apiErrorCode } from "@/lib/api/errors";
import { contractRequest } from "@/lib/api/client";
import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";

/**
 * `GET /threads/:id/diff`: the thread's changes against its start point. A thread with no build
 * yet answers 409, read as an empty patch. `activityAt` refetches it after each turn (SP-17).
 */
export function threadDiffQuery({
  threadId,
  activityAt,
}: {
  threadId: string;
  activityAt: number | undefined;
}) {
  return queryOptions({
    queryKey: ["threadDiff", threadId, activityAt],
    queryFn: async ({ signal }) => {
      try {
        return (await contractRequest("diff", { params: { id: threadId }, signal })).patch;
      } catch (error) {
        if (apiErrorCode(error) === "conflict") return "";
        throw error;
      }
    },
    placeholderData: keepPreviousData,
  });
}

export function useThreadDiff(args: { threadId: string; activityAt: number | undefined }) {
  return useQuery(threadDiffQuery(args));
}
