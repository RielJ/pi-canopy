import { contractRequest } from "@/lib/api/client";
import type { ChangesQuery } from "@pi-canopy/shared/changes/changes";
import { useQuery } from "@tanstack/react-query";

/** A turn's edits so far are readable while it runs, so an open view follows them. */
const RUNNING_REFETCH_MS = 10_000;

/**
 * What one node changed. `activityAt` refetches it after each turn; until the new answer arrives
 * the old one stays, but never another node's or scope's.
 */
export function useNodeChanges({
  threadId,
  scope,
  activityAt,
  isRunning,
}: {
  /** Undefined: no single node is shown. */
  threadId: string | undefined;
  scope: ChangesQuery;
  activityAt: number | undefined;
  isRunning: boolean;
}) {
  return useQuery({
    queryKey: ["changes", threadId, scope, activityAt],
    queryFn: ({ signal }) =>
      contractRequest("changes", { params: { id: threadId ?? "" }, query: scope, signal }),
    enabled: threadId !== undefined,
    refetchInterval: isRunning ? RUNNING_REFETCH_MS : false,
    placeholderData: (previous, query) =>
      query?.queryKey[1] === threadId && isSameScope(query?.queryKey[2], scope)
        ? previous
        : undefined,
  });
}

/** What each node below a HEAD changed, the HEAD's own work first. */
export function useTreeChanges({
  threadId,
  turn,
  activityAt,
  progress,
  enabled,
}: {
  threadId: string;
  turn: number | undefined;
  /** The latest activity in the tree. */
  activityAt: number | undefined;
  /** Changes with the tree's review gate, which can move without a turn. */
  progress: string;
  enabled: boolean;
}) {
  return useQuery({
    queryKey: ["treeChanges", threadId, { turn }, activityAt, progress],
    queryFn: ({ signal }) =>
      contractRequest("treeChanges", { params: { id: threadId }, query: { turn }, signal }),
    enabled,
    placeholderData: (previous, query) =>
      query?.queryKey[1] === threadId && isSameScope(query?.queryKey[2], { turn })
        ? previous
        : undefined,
  });
}

function isSameScope(previous: unknown, { turn, commit }: ChangesQuery): boolean {
  if (typeof previous !== "object" || previous === null) return false;
  const before: ChangesQuery = previous;
  return before.turn === turn && before.commit === commit;
}
