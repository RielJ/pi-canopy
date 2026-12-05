import { z } from "zod";
import { TagListInputSchema } from "../threads/tags";
import {
  MAX_TASK_BLOCKERS,
  TaskBodySchema,
  TaskKindSchema,
  TaskPrioritySchema,
  TaskRefSchema,
  TaskSlugSchema,
  TaskTitleSchema,
} from "./task";

/**
 * Agent tools over tasks (tracker spec FR-A1–A5). Registered for every graph thread and Improve
 * driver. Tasks are named by slug in arguments, since that is what the agent sees.
 */

export const SEARCH_TASKS_TOOL_NAME = "search_tasks";
export const FILE_TASK_TOOL_NAME = "file_task";
export const LINK_BLOCKER_TOOL_NAME = "link_blocker";
export const UPDATE_TASK_TOOL_NAME = "update_task";
export const TAKE_TASK_TOOL_NAME = "take_task";

export const MAX_SEARCH_TASKS_RESULTS = 20;

/**
 * Codes a task tool failure starts its text with (`<code>: <message>`), so the agent can recover
 * and tests can assert on them. `cycle` and `task_taken` match the HTTP error codes.
 */
export const TASK_TOOL_ERROR_CODES = [
  "unknown_task",
  "cycle",
  "task_taken",
  "no_taken_task",
  "has_task",
  "task_closed",
] as const;
export type TaskToolErrorCode = (typeof TASK_TOOL_ERROR_CODES)[number];

/** `search_tasks` arguments (FR-A1). Open tasks only; Done and Dropped are never returned. */
export const SearchTasksArgsSchema = z.strictObject({
  query: z
    .string()
    .optional()
    .describe("Words to find in a task's title, slug, tags or body. Omit to list open tasks."),
  kind: TaskKindSchema.optional(),
  state: z.enum(["ready", "taken", "waiting"]).optional(),
});
export type SearchTasksArgs = z.infer<typeof SearchTasksArgsSchema>;

/** `search_tasks` result `details`: at most `MAX_SEARCH_TASKS_RESULTS`, most unblocks first. */
export const SearchTasksResultSchema = z.object({
  tasks: z.array(TaskRefSchema).max(MAX_SEARCH_TASKS_RESULTS),
});
export type SearchTasksResult = z.infer<typeof SearchTasksResultSchema>;

/** SP-28: optional; the description tells the agent when to use each level, and when to skip it. */
const PRIORITY_ARG = TaskPrioritySchema.optional().describe(
  "urgent: blocks the feature or breaks the main flow. high: a real defect users will hit. " +
    "medium: a normal fix or feature. low: polish. Leave it out when unsure; the user triages.",
);

/** `file_task` arguments (FR-A2). */
export const FileTaskArgsSchema = z
  .strictObject({
    title: TaskTitleSchema.describe(
      "One sentence that states the problem, e.g. 'Graph cards overlap after a window resize'.",
    ),
    body: TaskBodySchema.pipe(z.string().trim().min(1)).describe(
      "Markdown: context, how to reproduce, options considered. Enough to start work cold.",
    ),
    kind: TaskKindSchema.describe(
      "bug: something is broken. question: a design decision. feature: new behaviour.",
    ),
    tags: TagListInputSchema.optional(),
    priority: PRIORITY_ARG,
    blockedBy: z
      .array(TaskSlugSchema)
      .max(MAX_TASK_BLOCKERS)
      .optional()
      .describe("Slugs of open tasks that must be Done first."),
    distinct: z
      .boolean()
      .optional()
      .describe("Set after a duplicate result when this task really is different. Needs reason."),
    reason: z.string().trim().min(1).optional().describe("Why it differs from the matches."),
    take: z
      .boolean()
      .optional()
      .describe("Take the new task for this thread. Fails with has_task if it already has one."),
  })
  .refine((a) => a.distinct !== true || a.reason !== undefined, {
    message: "distinct needs a reason",
    path: ["reason"],
  });
export type FileTaskArgs = z.infer<typeof FileTaskArgsSchema>;

/**
 * `file_task` result `details`. `duplicate` created nothing: take or link a match, or call again
 * with `distinct: true` and a `reason`. The transcript's Filed card (FR-A5) renders `filed`.
 */
export const FileTaskResultSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("filed"), task: TaskRefSchema }),
  z.object({ outcome: z.literal("duplicate"), matches: z.array(TaskRefSchema).min(1) }),
]);
export type FileTaskResult = z.infer<typeof FileTaskResultSchema>;

/** `link_blocker` arguments (FR-A3): `task` waits on `blockedBy`. Refused if it closes a cycle. */
export const LinkBlockerArgsSchema = z.strictObject({
  task: TaskSlugSchema,
  blockedBy: TaskSlugSchema,
});
export type LinkBlockerArgs = z.infer<typeof LinkBlockerArgsSchema>;

export const LinkBlockerResultSchema = z.object({ task: TaskRefSchema, blocker: TaskRefSchema });
export type LinkBlockerResult = z.infer<typeof LinkBlockerResultSchema>;

/** `update_task` arguments (FR-A4): edits only the task the calling thread has taken. */
export const UpdateTaskArgsSchema = z
  .strictObject({
    body: TaskBodySchema.optional(),
    kind: TaskKindSchema.optional(),
    tags: TagListInputSchema.optional(),
    priority: PRIORITY_ARG,
  })
  .refine((a) => Object.values(a).some((value) => value !== undefined), {
    message: "change at least one of body, kind, tags, priority",
  });
export type UpdateTaskArgs = z.infer<typeof UpdateTaskArgsSchema>;

export const UpdateTaskResultSchema = z.object({ task: TaskRefSchema });
export type UpdateTaskResult = z.infer<typeof UpdateTaskResultSchema>;

/**
 * `take_task` arguments (FR-G1): the calling thread takes an open task. Fails with `task_taken`
 * (another live thread holds it), `has_task` (this thread holds a different one), `task_closed`
 * (Done or Dropped) or `unknown_task`. Taking the task this thread already holds is a no-op.
 */
export const TakeTaskArgsSchema = z.strictObject({ task: TaskSlugSchema });
export type TakeTaskArgs = z.infer<typeof TakeTaskArgsSchema>;

export const TakeTaskResultSchema = z.object({ task: TaskRefSchema });
export type TakeTaskResult = z.infer<typeof TakeTaskResultSchema>;
