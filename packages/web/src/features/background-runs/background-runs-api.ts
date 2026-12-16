import { contractRequest } from "@/lib/api/client";
import {
  isRunLive,
  type BackgroundMemberFile,
  type BackgroundRun,
} from "@pi-canopy/shared/contract/background-runs/background-runs";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

export const backgroundRunsKey = (threadId: string) => ["background-runs", threadId] as const;

/** How often a card refreshes while a member runs or a run the transcript names is not listed yet. */
export const LIVE_REFRESH_MS = 2000;

/** True while the list should refresh: a member still runs, or the server has not seen a run yet. */
export function needsRefresh(
  runs: readonly BackgroundRun[] | undefined,
  expected: Iterable<string>,
): boolean {
  if (runs === undefined) return false;
  if (runs.some(isRunLive)) return true;
  const listed = new Set(runs.map((run) => run.runId));
  for (const id of expected) if (!listed.has(id)) return true;
  return false;
}

/**
 * The background runs the thread started, oldest first. Asks only once the transcript names a
 * run (`expected`, the run ids of its calls), so a chat with none never polls.
 */
export function useBackgroundRuns(threadId: string, expected: ReadonlySet<string>) {
  return useQuery({
    queryKey: backgroundRunsKey(threadId),
    queryFn: ({ signal }) =>
      contractRequest("listBackgroundRuns", { params: { id: threadId }, signal }),
    select: (response) => response.runs,
    enabled: expected.size > 0,
    refetchInterval: (query) =>
      needsRefresh(query.state.data?.runs, expected) ? LIVE_REFRESH_MS : false,
  });
}

/**
 * One member's prompt or final output. Refetches while the member runs, so Output fills in.
 * `live` is part of the key: the output file lands as the member finishes, often after the last
 * poll, so the finished member reads it afresh instead of keeping a running poll's empty answer.
 */
export function useMemberFile({
  threadId,
  runId,
  memberKey,
  file,
  live,
}: {
  threadId: string;
  runId: string;
  memberKey: string;
  file: BackgroundMemberFile;
  live: boolean;
}) {
  return useQuery({
    queryKey: [...backgroundRunsKey(threadId), runId, memberKey, file, live] as const,
    queryFn: ({ signal }) =>
      contractRequest("backgroundMemberFile", {
        params: { id: threadId, runId, key: memberKey, file },
        signal,
      }),
    placeholderData: keepPreviousData,
    refetchInterval: live ? LIVE_REFRESH_MS : false,
  });
}
