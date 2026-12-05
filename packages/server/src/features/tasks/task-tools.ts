/**
 * The agent's task tools (tracker spec FR-A1–A4, FR-G1): `search_tasks`, `file_task`,
 * `link_blocker`, `update_task` and `take_task`. The calling thread's project is the task project. A failure is `isError: true`
 * with text `<code>: <message>` (`TASK_TOOL_ERROR_CODES`).
 *
 * Every write uses `tool:<conversation>:<callId>` as its `requestId`, so a replayed call after a
 * restart returns the stored result instead of writing again. `take_task` needs none: taking the
 * task the thread already holds succeeds, so a replay returns the same result.
 */
import {
  defineTool,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import type { TaskRef, TaskRow } from "@pi-canopy/shared/tasks/task";
import {
  FILE_TASK_TOOL_NAME,
  FileTaskArgsSchema,
  type FileTaskResult,
  LINK_BLOCKER_TOOL_NAME,
  LinkBlockerArgsSchema,
  type LinkBlockerResult,
  SEARCH_TASKS_TOOL_NAME,
  SearchTasksArgsSchema,
  type SearchTasksResult,
  TAKE_TASK_TOOL_NAME,
  TakeTaskArgsSchema,
  type TakeTaskResult,
  UPDATE_TASK_TOOL_NAME,
  UpdateTaskArgsSchema,
  type UpdateTaskResult,
} from "@pi-canopy/shared/tasks/task-tools";
import { z } from "zod";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { projectIdOf } from "@/features/threads/views/views";
import { type TaskFailure, type TaskService, taskRef } from "./task-service";

function parameters(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(schema, { io: "input" });
  return rest;
}

function errorResult(text: string): ToolExecutionResult {
  return { output: [{ type: "text", text }], isError: true };
}

/** A service failure as tool text. Codes the agent cannot act on keep their HTTP name. */
function failed(failure: TaskFailure): ToolExecutionResult {
  return errorResult(`${failure.code}: ${failure.message}`);
}

function refLine(ref: TaskRef): string {
  const unblocks = ref.unblocks > 0 ? `, unblocks ${ref.unblocks}` : "";
  return `- ${ref.slug} [${ref.kind}, ${ref.state}${unblocks}]: ${ref.title}`;
}

function requestIdOf(api: ToolExecutionApi): string {
  return `tool:${String(api.conversationId)}:${api.callId}`;
}

export function createTaskTools({
  service,
  projection,
}: {
  /** Called only when a tool runs, after the tasks feature built it. */
  service: () => TaskService;
  projection: () => ThreadProjection;
}): ToolRegistration[] {
  /** The calling thread's id and project, or an error result. */
  function caller(
    api: ToolExecutionApi,
  ):
    | { readonly ok: true; readonly threadId: string; readonly projectId: string }
    | { readonly ok: false; readonly result: ToolExecutionResult } {
    const threadId = String(api.conversationId);
    const built = projection();
    const thread = built.thread(threadId);
    if (thread === undefined || thread.doc.deletedAt !== undefined) {
      return { ok: false, result: errorResult("This thread has no row.") };
    }
    const projectId = projectIdOf(built, thread);
    if (projectId === undefined) {
      return { ok: false, result: errorResult("This thread belongs to no project.") };
    }
    return { ok: true, threadId, projectId };
  }

  const search = defineTool({
    name: SEARCH_TASKS_TOOL_NAME,
    description:
      "Search this project's open tasks (Ready, Taken, Waiting) before filing one. Most-unblocking first.",
    parameters: parameters(SearchTasksArgsSchema),
    replay: "safe",
    execute: async (rawArgs, api) => {
      const args = SearchTasksArgsSchema.safeParse(rawArgs);
      if (!args.success) return errorResult(z.prettifyError(args.error));
      const who = caller(api);
      if (!who.ok) return who.result;
      const tasks = service()
        .search({ projectId: who.projectId, ...args.data })
        .map(taskRef);
      const text = tasks.length === 0 ? "No open tasks match." : tasks.map(refLine).join("\n");
      return {
        output: [{ type: "text", text }],
        details: { tasks } satisfies SearchTasksResult,
      };
    },
  });

  const file = defineTool({
    name: FILE_TASK_TOOL_NAME,
    description:
      "File a task for work found but not done now. Checks for duplicates first: on a duplicate " +
      "result, take or link a match, or call again with distinct: true and a reason. " +
      "take: true also takes the new task for this thread.",
    parameters: parameters(FileTaskArgsSchema),
    replay: "safe",
    execute: async (rawArgs, api): Promise<ToolExecutionResult> => {
      const args = FileTaskArgsSchema.safeParse(rawArgs);
      if (!args.success) return errorResult(z.prettifyError(args.error));
      const who = caller(api);
      if (!who.ok) return who.result;
      const outcome = await service().fileTask({
        requestId: requestIdOf(api),
        projectId: who.projectId,
        threadId: who.threadId,
        ...args.data,
      });
      if (outcome.kind === "error") return failed(outcome);
      if (outcome.kind === "duplicate") {
        const matches = outcome.matches.map((row: TaskRow) => taskRef(row));
        const [first, ...rest] = matches;
        if (first === undefined) return errorResult("duplicate: no matches");
        return {
          output: [
            {
              type: "text",
              text:
                "Nothing filed. These open tasks look the same:\n" +
                matches.map(refLine).join("\n") +
                "\nTake or link one of them, or call file_task again with distinct: true and a reason.",
            },
          ],
          details: { outcome: "duplicate", matches: [first, ...rest] } satisfies FileTaskResult,
        };
      }
      const task = taskRef(outcome.task);
      const taken = args.data.take === true ? " This thread has taken it." : "";
      return {
        output: [{ type: "text", text: `Filed ${task.slug} (${task.state}).${taken}` }],
        details: { outcome: "filed", task } satisfies FileTaskResult,
      };
    },
  });

  const link = defineTool({
    name: LINK_BLOCKER_TOOL_NAME,
    description: "Record that one task waits on another (by slug). Refused if it closes a cycle.",
    parameters: parameters(LinkBlockerArgsSchema),
    replay: "safe",
    execute: async (rawArgs, api) => {
      const args = LinkBlockerArgsSchema.safeParse(rawArgs);
      if (!args.success) return errorResult(z.prettifyError(args.error));
      const who = caller(api);
      if (!who.ok) return who.result;
      const result = await service().linkBySlug({
        requestId: requestIdOf(api),
        projectId: who.projectId,
        slug: args.data.task,
        blockedBySlug: args.data.blockedBy,
      });
      if (result.kind === "error") return failed(result);
      const details = {
        task: taskRef(result.task),
        blocker: taskRef(result.blocker),
      } satisfies LinkBlockerResult;
      return {
        output: [
          {
            type: "text",
            text: `${details.task.slug} now waits on ${details.blocker.slug} (${details.task.state}).`,
          },
        ],
        details,
      };
    },
  });

  const update = defineTool({
    name: UPDATE_TASK_TOOL_NAME,
    description:
      "Update the body, kind, tags or priority of the task this thread has taken. " +
      "Set priority only when the evidence is clear; the user triages the rest.",
    parameters: parameters(UpdateTaskArgsSchema),
    replay: "safe",
    execute: async (rawArgs, api) => {
      const args = UpdateTaskArgsSchema.safeParse(rawArgs);
      if (!args.success) return errorResult(z.prettifyError(args.error));
      const who = caller(api);
      if (!who.ok) return who.result;
      const result = await service().updateTaken({
        requestId: requestIdOf(api),
        threadId: who.threadId,
        edit: args.data,
      });
      if (result.kind === "error") return failed(result);
      const task = taskRef(result.task);
      return {
        output: [{ type: "text", text: `Updated ${task.slug}.` }],
        details: { task } satisfies UpdateTaskResult,
      };
    },
  });

  const take = defineTool({
    name: TAKE_TASK_TOOL_NAME,
    description:
      "Take an open task (by slug) for this thread: this thread then works on it. One task per thread; " +
      "a task another thread holds cannot be taken.",
    parameters: parameters(TakeTaskArgsSchema),
    replay: "safe",
    execute: async (rawArgs, api) => {
      const args = TakeTaskArgsSchema.safeParse(rawArgs);
      if (!args.success) return errorResult(z.prettifyError(args.error));
      const who = caller(api);
      if (!who.ok) return who.result;
      const tasks = service();
      await tasks.store.ready();
      const found = tasks.store.list(who.projectId).find((task) => task.slug === args.data.task);
      if (found === undefined) {
        return errorResult(`unknown_task: No task with slug ${args.data.task}`);
      }
      const result = await tasks.takeTask({ taskId: found.id, threadId: who.threadId });
      if (result.kind === "error") return failed(result);
      const task = taskRef(result.task);
      return {
        output: [{ type: "text", text: `This thread has taken ${task.slug}.` }],
        details: { task } satisfies TakeTaskResult,
      };
    },
  });

  return [search, file, link, update, take];
}
