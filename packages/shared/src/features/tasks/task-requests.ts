import { z } from "zod";
import { ThreadIdSchema } from "../keys";
import { RequestIdSchema } from "../route";
import {
  MAX_TASK_BODY_LENGTH,
  TaskClosedSchema,
  TaskEditSchema,
  TaskIdSchema,
  TaskPrioritySchema,
  TaskRowSchema,
} from "./task";

/** `:id` path parameter of `/tasks/:id`. */
export const TaskParamsSchema = z.object({ id: TaskIdSchema });
/** `/tasks/:id/blockers/:blockerId`. */
export const TaskBlockerParamsSchema = z.object({ id: TaskIdSchema, blockerId: TaskIdSchema });

/** `GET /projects/:id/tasks`: every task, closed ones included, in creation order. */
export const ListTasksResponseSchema = z.object({ tasks: z.array(TaskRowSchema) });
export type ListTasksResponse = z.infer<typeof ListTasksResponseSchema>;

/** Response of every request that returns one task. */
export const TaskResponseSchema = z.object({ task: TaskRowSchema });
export type TaskResponse = z.infer<typeof TaskResponseSchema>;

/**
 * `POST /projects/:id/tasks`: the user's free description. The task is created at once with the
 * first line as its title and kind `question`; a background model call then sets title, kind and
 * tags unless the user has edited them first.
 */
export const CreateTaskRequestSchema = z.object({
  requestId: RequestIdSchema,
  text: z.string().trim().min(1, { message: "Describe the task" }).max(MAX_TASK_BODY_LENGTH),
  /** Set by the user in the New task dialog; the model call never sets it. */
  priority: TaskPrioritySchema.optional(),
});
export type CreateTaskRequest = z.infer<typeof CreateTaskRequestSchema>;

/** `PATCH /tasks/:id`. */
export const PatchTaskRequestSchema = z.object({
  requestId: RequestIdSchema,
  edit: TaskEditSchema,
});
export type PatchTaskRequest = z.infer<typeof PatchTaskRequestSchema>;

/** `POST /tasks/:id/close`. Closing a taken task does not stop its thread. */
export const CloseTaskRequestSchema = z.object({
  requestId: RequestIdSchema,
  closed: TaskClosedSchema,
});
export type CloseTaskRequest = z.infer<typeof CloseTaskRequestSchema>;

/** `POST /tasks/:id/link`: the thread works on the task. 409 when either is taken. */
export const LinkTaskRequestSchema = z.object({
  requestId: RequestIdSchema,
  threadId: ThreadIdSchema,
});
export type LinkTaskRequest = z.infer<typeof LinkTaskRequestSchema>;

/** `POST /tasks/:id/blockers`: `:id` waits on `blockerId`. 409 `cycle` if it closes one. */
export const AddTaskBlockerRequestSchema = z.object({
  requestId: RequestIdSchema,
  blockerId: TaskIdSchema,
});
export type AddTaskBlockerRequest = z.infer<typeof AddTaskBlockerRequestSchema>;

/**
 * `POST /tasks/:id/undo-file`: the Filed card's Undo. Deletes a task that was never taken and that
 * no task waits on; otherwise closes it as `dropped`.
 */
export const UndoFileTaskResponseSchema = z.object({ outcome: z.enum(["deleted", "dropped"]) });
export type UndoFileTaskResponse = z.infer<typeof UndoFileTaskResponseSchema>;
