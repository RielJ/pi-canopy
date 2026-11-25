import { useTasks } from "@/features/tasks/queries";

/**
 * The Tracker nav badge: how many of the project's tasks are Ready (open, unblocked and held by no
 * thread). The task list is live over the `tasks` topic, so the count follows every change.
 */
export function useTrackerBadgeCount(projectId: string): number {
  const tasks = useTasks(projectId);
  return tasks.data?.filter((row) => row.state === "ready").length ?? 0;
}
