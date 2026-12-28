/**
 * `search_tasks`, `link_blocker`, `update_task`, `take_task` and `close_task` (tracker spec FR-A1,
 * FR-A3, FR-A4, FR-G1): a node works with the tasks of its tree's project, by slug. A failure's
 * text is `<code>: <message>`, so the agent can recover. `file_task` is in `file-task-tool.ts`.
 */
import { TagListInputSchema } from "@pi-canopy/shared/keys";
import {
  TaskBodySchema,
  TaskKindSchema,
  type TaskRef,
  TaskSlugSchema,
} from "@pi-canopy/shared/tasks/task";
import { z } from "zod";
import {
  defineNodeTool,
  type SyncNodeTool,
  toolError,
  type ToolOutcome,
  toolText,
} from "@/features/trees/tools/define-tool";
import { PriorityArgSchema, taskCaller, type TaskToolDeps } from "./task-caller";
import { type TaskFailure, taskRef } from "./task-service";

const SearchArgsSchema = z.strictObject({
  query: z
    .string()
    .optional()
    .describe("Words to find in a task's title, slug, tags or body. Omit to list open tasks."),
  kind: TaskKindSchema.optional(),
  state: z.enum(["ready", "taken", "waiting"]).optional(),
});

const LinkArgsSchema = z.strictObject({
  task: TaskSlugSchema.describe("The task that waits."),
  blockedBy: TaskSlugSchema.describe("The task that must be Done first."),
});

const UpdateArgsSchema = z
  .strictObject({
    body: TaskBodySchema.optional(),
    kind: TaskKindSchema.optional(),
    tags: TagListInputSchema.optional(),
    priority: PriorityArgSchema,
  })
  .refine((args) => Object.values(args).some((value) => value !== undefined), {
    message: "change at least one of body, kind, tags, priority",
  });

const TakeArgsSchema = z.strictObject({ task: TaskSlugSchema });

const CloseArgsSchema = z.strictObject({
  task: TaskSlugSchema,
  note: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe(
      "What finished it and how you checked, with the commit. Saved on the task for good, so leave " +
        "out what will change, such as whether it is merged yet: canopy adds that at the merge.",
    ),
});

const failed = ({ code, message }: TaskFailure): ToolOutcome => toolError(`${code}: ${message}`);

function refLine(ref: TaskRef): string {
  const unblocks = ref.unblocks > 0 ? `, unblocks ${ref.unblocks}` : "";
  return `- ${ref.slug} [${ref.kind}, ${ref.state}${unblocks}]: ${ref.title}`;
}

export type TaskToolName =
  "search_tasks" | "link_blocker" | "update_task" | "take_task" | "close_task";

export function createTaskTools(deps: TaskToolDeps): Readonly<Record<TaskToolName, SyncNodeTool>> {
  return {
    search_tasks: defineNodeTool({
      name: "search_tasks",
      description:
        "Search this project's open tasks (ready, taken, waiting) before filing one. " +
        "Most-unblocking first.",
      args: SearchArgsSchema,
      execute(args, { threadId }) {
        const caller = taskCaller(deps, threadId);
        if (!caller.ok) return caller.refused;
        const found = caller.service.search({ ...args, projectId: caller.projectId });
        if (found.length === 0) return toolText("No open tasks match.");
        return toolText(found.map((row) => refLine(taskRef(row))).join("\n"));
      },
    }),

    link_blocker: defineNodeTool({
      name: "link_blocker",
      description: "Record that one task waits on another (by slug). Refused if it closes a cycle.",
      args: LinkArgsSchema,
      execute({ task, blockedBy }, { threadId, key }) {
        const caller = taskCaller(deps, threadId);
        if (!caller.ok) return caller.refused;
        const linked = caller.service.linkBySlug({
          requestId: `tool:${key}`,
          projectId: caller.projectId,
          slug: task,
          blockedBySlug: blockedBy,
        });
        if (linked.kind === "error") return failed(linked);
        return toolText(
          `${linked.task.slug} now waits on ${linked.blocker.slug} (${linked.task.state}).`,
        );
      },
    }),

    update_task: defineNodeTool({
      name: "update_task",
      description:
        "Update the body, kind, tags or priority of the task this thread has taken. " +
        "Set priority only when the evidence is clear; the user triages the rest.",
      args: UpdateArgsSchema,
      execute(edit, { threadId, key }) {
        const caller = taskCaller(deps, threadId);
        if (!caller.ok) return caller.refused;
        const updated = caller.service.updateTaken({ requestId: `tool:${key}`, threadId, edit });
        if (updated.kind === "error") return failed(updated);
        return toolText(`Updated ${updated.task.slug}.`);
      },
    }),

    take_task: defineNodeTool({
      name: "take_task",
      description:
        "Take an open task (by slug) for this thread: the user then sees it on this thread. One open " +
        "task per thread; a task another thread holds cannot be taken. Canopy marks it done when " +
        "your work is merged, or when you are done if there is nothing to merge.",
      args: TakeArgsSchema,
      execute({ task: slug }, { threadId }) {
        const caller = taskCaller(deps, threadId);
        if (!caller.ok) return caller.refused;
        const { service, projectId } = caller;
        const task = service.store.list(projectId).find((one) => one.slug === slug);
        if (task === undefined) return toolError(`unknown_task: No task with slug ${slug}`);
        // Needs no request id: taking the task the thread already holds changes nothing.
        const taken = service.takeTask({ taskId: task.id, threadId });
        if (taken.kind === "error") return failed(taken);
        return toolText(`This thread has taken ${taken.task.slug}.`);
      },
    }),

    close_task: defineNodeTool({
      name: "close_task",
      description:
        "Mark a task of this project (by slug) as done, also one another thread has taken. Not for " +
        "a task whose thread's work is still to be merged: canopy does that at the merge. Only " +
        "when its work is finished and checked; tasks that wait on it can then start. If you " +
        "think a task should be dropped instead, tell the user.",
      args: CloseArgsSchema,
      execute({ task: slug, note }, { threadId, key }) {
        const caller = taskCaller(deps, threadId);
        if (!caller.ok) return caller.refused;
        const { service, projectId } = caller;
        const closed = service.finishBySlug({ requestId: `tool:${key}`, projectId, slug, note });
        if (closed.kind === "error") return failed(closed);
        return toolText(
          closed.kind === "already_done"
            ? `${slug} is already done.`
            : `Closed ${closed.task.slug} as done.`,
        );
      },
    }),
  };
}
