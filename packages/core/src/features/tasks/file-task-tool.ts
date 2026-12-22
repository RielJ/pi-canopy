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
  TaskPrioritySchema,
  TaskSlugSchema,
  TaskTitleSchema,
} from "@pi-canopy/shared/tasks/task";
import { z } from "zod";
import type { ThreadRecords } from "@/features/trees/records/thread-records";
import {
  defineNodeTool,
  type NodeTool,
  toolError,
  toolText,
} from "@/features/trees/tools/define-tool";
import { taskRef, type TaskService } from "./task-service";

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
    priority: TaskPrioritySchema.optional().describe(
      "urgent: blocks the feature or breaks the main flow. high: a real defect users will hit. " +
        "medium: a normal fix or feature. low: polish. Leave it out when unsure; the user triages.",
    ),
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
  "Nothing was filed: these open tasks look the same. If yours really is different, call " +
  "file_task again with distinct: true and a reason.";

export function createFileTaskTool({
  records,
  tasks,
}: {
  records: Pick<ThreadRecords, "getThread" | "getTree">;
  /** Called only when the tool runs. Absent: the server has no tasks. */
  tasks?: (() => Pick<TaskService, "fileTask">) | undefined;
}): NodeTool {
  return defineNodeTool({
    name: FILE_TASK_TOOL_NAME,
    description:
      "File a task for work found but not done now. Checks for duplicates first: a duplicate " +
      "result files nothing and names the matches. take: true also takes the new task for this " +
      "thread.",
    args: ArgsSchema,
    execute({ tags, blockedBy, distinct, reason, take, ...fields }, { threadId, key }) {
      if (tasks === undefined) return toolError("This server has no tasks.");
      const thread = records.getThread(threadId);
      const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
      if (tree === undefined) return toolError("This node is gone.");
      if (tree.projectId === null) return toolError("This tree belongs to no project.");
      const outcome = tasks().fileTask({
        ...fields,
        requestId: `tool:${key}`,
        projectId: tree.projectId,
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
