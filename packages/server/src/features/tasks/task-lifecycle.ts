/**
 * FR-T4: a task follows the lifecycle of the thread that took it, in the same commit as the
 * thread's change (`threads/lifecycle/lifecycle.ts`), so a crash cannot leave the two out of step.
 * The task store's commit observer picks the change up.
 *
 * - The thread goes Done: the task gets `closed: "done"` and keeps `takenBy`.
 * - The thread is dropped: `takenBy` is cleared, so the task is Ready (or Waiting) again.
 * - The thread is reopened (Done back to active): the task's `closed` is cleared.
 *
 * Archive changes nothing. Only a task whose `takenBy` is the thread moves.
 */
import type { Tx } from "@earendil-works/pi-durable";
import { indexHasTask, TaskDocs, TaskIndex } from "./task-docs";

export type ThreadTaskEvent = "completed" | "dropped" | "reopened";

export async function taskFollowsThreadInTx(
  tx: Tx,
  input: {
    readonly threadId: string;
    /** The thread row's `taskId`; nothing happens without one. */
    readonly taskId: string | undefined;
    readonly event: ThreadTaskEvent;
    readonly now: number;
  },
): Promise<void> {
  if (input.taskId === undefined) return;
  // `tx.doc` on a family member creates it when absent: read only a task the index lists.
  if (!indexHasTask(await tx.doc(TaskIndex), input.taskId)) return;
  const task = (await tx.doc(TaskDocs, input.taskId, null)).task;
  if (task === null || task.takenBy !== input.threadId) return;
  switch (input.event) {
    case "completed":
      if (task.closed === "done") return;
      task.closed = "done";
      break;
    case "dropped":
      task.takenBy = null;
      break;
    case "reopened":
      if (task.closed === null) return;
      task.closed = null;
      break;
    default: {
      const exhaustive: never = input.event;
      return exhaustive;
    }
  }
  task.updatedAt = input.now;
}
