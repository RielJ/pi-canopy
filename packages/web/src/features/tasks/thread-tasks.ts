import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { useMemo } from "react";
import { useTasks } from "./queries";

/** True when `a` says more about its thread now than `b`: open before closed, then newest change. */
function isCloser(a: TaskRow, b: TaskRow): boolean {
  if ((a.closed === null) !== (b.closed === null)) return a.closed === null;
  return a.updatedAt > b.updatedAt;
}

/**
 * The task of each thread, by thread id: the open one it holds, else the last one it finished. A
 * dropped task is nobody's work, so it does not count.
 */
export function threadTasks(rows: readonly TaskRow[]): ReadonlyMap<string, TaskRow> {
  const byThread = new Map<string, TaskRow>();
  for (const row of rows) {
    if (row.takenBy === null || row.closed === "dropped") continue;
    const other = byThread.get(row.takenBy);
    if (other === undefined || isCloser(row, other)) byThread.set(row.takenBy, row);
  }
  return byThread;
}

/** {@link threadTasks} of the project's live task list; empty while it loads. */
export function useThreadTasks(projectId: string): ReadonlyMap<string, TaskRow> {
  const { data } = useTasks(projectId);
  return useMemo(() => threadTasks(data ?? []), [data]);
}
