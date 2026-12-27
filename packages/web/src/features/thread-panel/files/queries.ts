import { apiErrorCode } from "@/lib/api/errors";
import { contractRequest } from "@/lib/api/client";
import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";

/**
 * Nothing announces an edit in the middle of a turn, or one from a shell, so what is on screen asks
 * again. React Query pauses this while the browser tab is hidden.
 */
export const SHOWN_REFETCH_MS = 5_000;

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

/** The diff of a thread whose changes are on screen: it follows the folder. */
export function useThreadDiff(args: { threadId: string; activityAt: number | undefined }) {
  return useQuery({ ...threadDiffQuery(args), refetchInterval: SHOWN_REFETCH_MS });
}
