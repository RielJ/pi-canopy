import { z } from "zod";
import { TagListInputSchema, TagListSchema, ThreadIdSchema } from "../keys";

/**
 * Tasks: bugs, design questions and features filed per project by agents or the user. A task
 * exists without a thread; at most one live thread takes it. Its state is derived by the server,
 * never stored.
 */

export const TASK_KINDS = ["bug", "question", "feature"] as const;
export const TaskKindSchema = z.enum(TASK_KINDS);
export type TaskKind = z.infer<typeof TaskKindSchema>;

/** How much a task matters, most urgent first. Absent means unset: listed last. */
export const TASK_PRIORITIES = ["urgent", "high", "medium", "low"] as const;
export const TaskPrioritySchema = z.enum(TASK_PRIORITIES);
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;

/** Derived state. `waiting` means an open blocker; unrelated to the thread status. */
export const TASK_STATES = ["ready", "taken", "waiting", "done", "dropped"] as const;
export const TaskStateSchema = z.enum(TASK_STATES);
export type TaskState = z.infer<typeof TaskStateSchema>;

/** How a task was closed. Absent while open. */
export const TaskClosedSchema = z.enum(["done", "dropped"]);
export type TaskClosed = z.infer<typeof TaskClosedSchema>;

export const MAX_TASK_TITLE_LENGTH = 120;
export const MAX_TASK_BODY_LENGTH = 20_000;
export const MAX_TASK_SLUG_LENGTH = 64;
export const MAX_TASK_BLOCKERS = 32;

export const TaskIdSchema = z.string().min(1);
export type TaskId = z.infer<typeof TaskIdSchema>;

/** Kebab-case short id, unique per project. */
export const TaskSlugSchema = z
  .string()
  .max(MAX_TASK_SLUG_LENGTH)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { message: "a slug is lowercase words joined by -" });
export type TaskSlug = z.infer<typeof TaskSlugSchema>;

/** One sentence that states the problem. */
export const TaskTitleSchema = z.string().trim().min(1).max(MAX_TASK_TITLE_LENGTH);
export const TaskBodySchema = z.string().max(MAX_TASK_BODY_LENGTH);

/** Who filed the task: the user, or the thread whose agent filed it. */
export const TaskFiledBySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user") }),
  z.object({ kind: z.literal("thread"), threadId: ThreadIdSchema }),
]);
export type TaskFiledBy = z.infer<typeof TaskFiledBySchema>;

/** A stored task. */
export const TaskSchema = z.object({
  id: TaskIdSchema,
  projectId: z.string().min(1),
  slug: TaskSlugSchema,
  title: TaskTitleSchema,
  /** Markdown. */
  body: TaskBodySchema,
  kind: TaskKindSchema,
  tags: TagListSchema,
  /** Absent means unset. */
  priority: TaskPrioritySchema.optional(),
  /** Task ids this task waits on. No cycles. */
  blockedBy: z.array(TaskIdSchema).max(MAX_TASK_BLOCKERS),
  /** The one live thread working on it, or null. */
  takenBy: ThreadIdSchema.nullable(),
  /** Every thread that has ever taken it, oldest first. Includes `takenBy`. */
  threads: z.array(ThreadIdSchema),
  closed: TaskClosedSchema.nullable(),
  filedBy: TaskFiledBySchema,
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Task = z.infer<typeof TaskSchema>;

/** A task as lists show it: the stored task plus what is derived from the project's tasks. */
export const TaskRowSchema = TaskSchema.extend({
  state: TaskStateSchema,
  /** Open tasks whose `blockedBy` lists this one, directly. */
  unblocks: z.number().int().min(0),
});
export type TaskRow = z.infer<typeof TaskRowSchema>;

/** The short task reference thread rows, graph nodes and tool results carry. */
export const TaskRefSchema = z.object({
  id: TaskIdSchema,
  slug: TaskSlugSchema,
  title: z.string(),
  kind: TaskKindSchema,
  state: TaskStateSchema,
  unblocks: z.number().int().min(0),
});
export type TaskRef = z.infer<typeof TaskRefSchema>;

/** Editable fields. Tags go through the same normalising input as thread tags. */
export const TaskEditSchema = z
  .object({
    title: TaskTitleSchema.optional(),
    body: TaskBodySchema.optional(),
    kind: TaskKindSchema.optional(),
    tags: TagListInputSchema.optional(),
    /** A level sets it, `null` clears it. */
    priority: TaskPrioritySchema.nullable().optional(),
  })
  .refine((e) => Object.values(e).some((v) => v !== undefined), {
    message: "change at least one field",
  });
export type TaskEdit = z.infer<typeof TaskEditSchema>;
