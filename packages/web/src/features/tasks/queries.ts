import { useSyncClient } from "@/features/sync/sync-provider";
import { apiRequest } from "@/lib/api/client";
import type { ListTasksResponse } from "@pi-canopy/shared/api/endpoints";
import type { TasksPatchMessage } from "@pi-canopy/shared/sync/messages";
import type { TaskClosed, TaskEdit, TaskPriority, TaskRow } from "@pi-canopy/shared/tasks/task";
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
 * Task writes from the Tracker (FR-R8, R10). Each reply lands in the cache at once, as the patch the
 * `tasks` topic sends after it; the topic's own patch then changes nothing.
 */
export function useTaskWrites(projectId: string) {
  const queryClient = useQueryClient();
  const upsert = ({ task }: { task: TaskRow }) => {
    queryClient.setQueryData<ListTasksResponse>(tasksQueryKey(projectId), (current) =>
      applyTasksPatch(current, { reset: false, upsert: [task], removeIds: [] }),
    );
  };
  return {
    create: useMutation({
      // The composer's `requestId`, so a retried Send replays rather than files a second task.
      mutationFn: ({
        requestId,
        text,
        priority,
      }: {
        requestId: string;
        text: string;
        /** Seeds spec SP-27: absent leaves the task unset. */
        priority?: TaskPriority | undefined;
      }) =>
        apiRequest("createTask", {
          params: { id: projectId },
          body: { text, ...(priority === undefined ? {} : { priority }) },
          requestId,
        }),
      onSuccess: upsert,
    }),
    patch: useMutation({
      mutationFn: ({ taskId, edit }: { taskId: string; edit: TaskEdit }) =>
        apiRequest("patchTask", { params: { id: taskId }, body: { edit } }),
      onSuccess: upsert,
    }),
    close: useMutation({
      mutationFn: ({ taskId, closed }: { taskId: string; closed: TaskClosed }) =>
        apiRequest("closeTask", { params: { id: taskId }, body: { closed } }),
      onSuccess: upsert,
    }),
    reopen: useMutation({
      mutationFn: (taskId: string) =>
        apiRequest("reopenTask", { params: { id: taskId }, body: {} }),
      onSuccess: upsert,
    }),
    remove: useMutation({
      mutationFn: (taskId: string) =>
        apiRequest("deleteTask", { params: { id: taskId }, body: {} }),
      onSuccess: (_reply, taskId) => {
        queryClient.setQueryData<ListTasksResponse>(tasksQueryKey(projectId), (current) =>
          applyTasksPatch(current, { reset: false, upsert: [], removeIds: [taskId] }),
        );
      },
    }),
  };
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
