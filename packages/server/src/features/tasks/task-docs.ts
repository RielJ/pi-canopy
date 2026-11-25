/**
 * Tasks (tracker spec FR-T1): `canopy.tasks`, one session-scoped member per task id, plus
 * `canopy.taskIndex`, a session singleton with each project's task ids in creation order and the
 * recent write `requestId`s. Durable has no scan on `Harness`, so the index is how boot finds the
 * tasks. State is derived (`deriveTaskState`), never stored.
 */
import { defineDoc, defineDocFamily } from "@earendil-works/pi-durable";
import { TaskIdSchema, type Task, TaskSchema } from "@pi-canopy/shared/tasks/task";
import { z } from "zod";

const alwaysCheckpoint = (): boolean => true;

/**
 * The member wraps the task so a commit replaces it with one assignment. `task` is null only for a
 * member a write opened without a seed; writers check the index first, so none is ever stored.
 */
export type TaskDoc = { task: Task | null };

export const TaskDocSchema = z.object({ task: TaskSchema.nullable() });

export const TaskDocs = defineDocFamily<TaskDoc, Task | null>({
  kind: "canopy.tasks",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => ({ task: seed }),
  checkpointWhen: alwaysCheckpoint,
});

/** The result a replayed write returns: the task as it is now, or how the task went away. */
export const TaskReplaySchema = z.object({
  requestId: z.string().min(1),
  taskId: TaskIdSchema,
  outcome: z.enum(["task", "deleted", "dropped"]),
});
export type TaskReplay = z.infer<typeof TaskReplaySchema>;

/** The most write `requestId`s the index remembers; the oldest go first. */
export const MAX_TASK_REPLAYS = 500;

export const TaskIndexDocSchema = z.object({
  /** Task ids per project id, in creation order. A deleted task leaves its list. */
  projects: z.record(z.string(), z.array(TaskIdSchema)),
  /** Recent writes, oldest first, at most `MAX_TASK_REPLAYS`. */
  replays: z.array(TaskReplaySchema),
});
export type TaskIndexDoc = z.infer<typeof TaskIndexDocSchema>;

export const TaskIndex = defineDoc<TaskIndexDoc>({
  kind: "canopy.taskIndex",
  version: 1,
  scope: "session",
  initial: () => ({ projects: {}, replays: [] }),
  checkpointWhen: alwaysCheckpoint,
});

/** Whether `index` lists `taskId` in any project. */
export function indexHasTask(index: Pick<TaskIndexDoc, "projects">, taskId: string): boolean {
  return Object.values(index.projects).some((ids) => ids.includes(taskId));
}
