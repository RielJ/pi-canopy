import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { useMemo } from "react";
import { useTasks } from "./queries";

/** A thread's tasks, never none: the open one it holds first, then the last one it finished. */
export type ThreadTasks = readonly [TaskRow, ...TaskRow[]];

/** Open before closed, then newest change first. */
function byRelevance(a: TaskRow, b: TaskRow): number {
  return Number(a.closed !== null) - Number(b.closed !== null) || b.updatedAt - a.updatedAt;
}

/**
 * The tasks of each thread, by thread id. A dropped task is nobody's work, so it does not count.
 */
export function threadTasks(rows: readonly TaskRow[]): ReadonlyMap<string, ThreadTasks> {
  const byThread = new Map<string, [TaskRow, ...TaskRow[]]>();
  for (const row of rows.toSorted(byRelevance)) {
    if (row.takenBy === null || row.closed === "dropped") continue;
    const tasks = byThread.get(row.takenBy);
    if (tasks === undefined) byThread.set(row.takenBy, [row]);
    else tasks.push(row);
  }
  return byThread;
}

/** {@link threadTasks} of the project's live task list; empty while it loads. */
export function useThreadTasks(projectId: string): ReadonlyMap<string, ThreadTasks> {
  const { data } = useTasks(projectId);
  return useMemo(() => threadTasks(data ?? []), [data]);
}
