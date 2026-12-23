/**
 * `file_task` (tracker spec FR-A2): a node files a task in its tree's project. The result is a
 * {@link FileTaskResult} as JSON, which the transcript's Filed card reads.
 */
import { FILE_TASK_TOOL_NAME, type FileTaskResult } from "@pi-canopy/shared/canopy-tools/file-task";
import { TagListInputSchema } from "@pi-canopy/shared/keys";
import {
  MAX_TASK_BLOCKERS,
  TaskBodySchema,
  TaskKindSchema,
  TaskSlugSchema,
  TaskTitleSchema,
} from "@pi-canopy/shared/tasks/task";
import { z } from "zod";
import {
  defineNodeTool,
  type SyncNodeTool,
  toolError,
  toolText,
} from "@/features/trees/tools/define-tool";
import { PriorityArgSchema, taskCaller, type TaskToolDeps } from "./task-caller";
import { taskRef } from "./task-service";

const ArgsSchema = z
  .strictObject({
    title: TaskTitleSchema.describe(
      "One sentence that states the problem, e.g. 'Graph cards overlap after a window resize'.",
    ),
    body: TaskBodySchema.refine((body) => body.trim() !== "", "Say what the task is").describe(
      "Markdown: context, how to reproduce, options considered. Enough to start work cold.",
    ),
    kind: TaskKindSchema.describe(
      "bug: something is broken. question: a design decision. feature: new behaviour.",
    ),
    tags: TagListInputSchema.optional(),
    priority: PriorityArgSchema,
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
  .refine((args) => args.distinct !== true || args.reason !== undefined, {
    message: "distinct needs a reason",
    path: ["reason"],
  });

const DUPLICATE_HINT =
  "Nothing was filed: these open tasks look the same. Take or link one of them, or, if yours " +
  "really is different, call file_task again with distinct: true and a reason.";

export function createFileTaskTool(deps: TaskToolDeps): SyncNodeTool {
  return defineNodeTool({
    name: FILE_TASK_TOOL_NAME,
    description:
      "File a task for work found but not done now. Checks for duplicates first: a duplicate " +
      "result files nothing and names the matches. take: true also takes the new task for this " +
      "thread.",
    args: ArgsSchema,
    execute({ tags, blockedBy, distinct, reason, take, ...fields }, { threadId, key }) {
      const caller = taskCaller(deps, threadId);
      if (!caller.ok) return caller.refused;
      const outcome = caller.service.fileTask({
        ...fields,
        requestId: `tool:${key}`,
        projectId: caller.projectId,
        threadId,
        ...(tags === undefined ? {} : { tags }),
        ...(blockedBy === undefined ? {} : { blockedBy }),
        ...(distinct === undefined ? {} : { distinct }),
        ...(reason === undefined ? {} : { reason }),
        ...(take === undefined ? {} : { take }),
      });
      switch (outcome.kind) {
        case "error":
          return toolError(`${outcome.code}: ${outcome.message}`);
        case "duplicate": {
          const result = {
            outcome: "duplicate",
            matches: outcome.matches.map(taskRef),
          } satisfies FileTaskResult;
          return toolText(JSON.stringify({ ...result, hint: DUPLICATE_HINT }));
        }
        case "filed":
          return toolText(
            JSON.stringify({
              outcome: "filed",
              task: taskRef(outcome.task),
            } satisfies FileTaskResult),
          );
      }
    },
  });
}
