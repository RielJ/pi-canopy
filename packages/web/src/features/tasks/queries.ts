import { useSyncClient } from "@/features/sync/sync-provider";
import { apiRequest } from "@/lib/api/client";
import type { ListTasksResponse } from "@pi-canopy/shared/api/endpoints";
import type { TasksPatchMessage } from "@pi-canopy/shared/sync/messages";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

export const tasksQueryKey = (projectId: string) => ["tasks", projectId] as const;

/**
 * A `tasks.patch` (tracker spec FR-R11) applied to a cached list: a `reset` replaces it, else rows
 * in `upsert` replace theirs or join the end, and `removeIds` leave. Order is creation order.
 */
export function applyTasksPatch(
  current: ListTasksResponse | undefined,
  patch: Pick<TasksPatchMessage, "reset" | "upsert" | "removeIds">,
): ListTasksResponse {
  if (patch.reset) return { tasks: patch.upsert };
  const upserts = new Map(patch.upsert.map((row) => [row.id, row]));
  const removed = new Set(patch.removeIds);
  const kept: TaskRow[] = [];
  for (const row of current?.tasks ?? []) {
    if (removed.has(row.id)) continue;
    kept.push(upserts.get(row.id) ?? row);
    upserts.delete(row.id);
  }
  return { tasks: [...kept, ...upserts.values()] };
}

/**
 * Every task of `projectId`, with derived state, kept fresh by the `tasks` topic: the subscribe
 * answers with a `reset`, and each write's patch lands in the cache without a refetch.
 */
export function useTasks(projectId: string) {
  const queryClient = useQueryClient();
  const sync = useSyncClient();
  useEffect(
    () =>
      sync.subscribeTasks(projectId, (patch) => {
        queryClient.setQueryData<ListTasksResponse>(tasksQueryKey(projectId), (current) =>
          applyTasksPatch(current, patch),
        );
      }),
    [sync, queryClient, projectId],
  );
  return useQuery({
    queryKey: tasksQueryKey(projectId),
    queryFn: ({ signal }) => apiRequest("listTasks", { params: { id: projectId }, signal }),
    select: (data) => data.tasks,
  });
}

/**
 * The Filed card's Undo (FR-A5): deletes the task, or closes it as dropped when it was taken or
 * another task waits on it. The sync topic carries the list change.
 */
export function useUndoFileTask() {
  return useMutation({
    mutationFn: (taskId: string) =>
      apiRequest("undoFileTask", { params: { id: taskId }, body: {} }),
  });
}
