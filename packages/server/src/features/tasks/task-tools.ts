/**
 * The agent's task tools (tracker spec FR-A1–A4, FR-G1): `search_tasks`, `file_task`,
 * `link_blocker`, `update_task` and `take_task`, engine-neutral (option1-rewrite.md R5). The
 * calling node's project is the task project. A failure is `isError: true` with text
 * `<code>: <message>` (`TASK_TOOL_ERROR_CODES`).
 *
 * Tasks are project documents, so both engines write them through the one `TaskService` until
 * project documents move to SQLite (slice 46). Every write uses `tool:<nodeId>:<toolCallId>` as its
 * `requestId`, so a replayed call after a restart returns the stored result instead of writing
 * again. `take_task` needs none: taking the task the thread already holds succeeds, so a replay
 * returns the same result.
 */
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
import {
  type CanopyPorts,
  type CanopyTool,
  type CanopyToolCall,
  type CanopyToolResult,
  callKey,
  defineCanopyTool,
  toolError,
  toolText,
} from "@/features/engine/tools/canopy-tool";
import { type TaskFailure, type TaskService, taskRef } from "./task-service";

/** A service failure as tool text. Codes the agent cannot act on keep their HTTP name. */
function failed(failure: TaskFailure): CanopyToolResult {
  return toolError(`${failure.code}: ${failure.message}`);
}

function refLine(ref: TaskRef): string {
  const unblocks = ref.unblocks > 0 ? `, unblocks ${ref.unblocks}` : "";
  return `- ${ref.slug} [${ref.kind}, ${ref.state}${unblocks}]: ${ref.title}`;
}

function requestIdOf(call: CanopyToolCall): string {
  return `tool:${callKey(call)}`;
}

/** The calling node's id and project, or an error result. */
async function caller(
  call: CanopyToolCall,
  { store }: CanopyPorts,
): Promise<
  | { readonly ok: true; readonly threadId: string; readonly projectId: string }
  | { readonly ok: false; readonly result: CanopyToolResult }
> {
  const node = await store.node(call.nodeId);
  if (node === undefined) return { ok: false, result: toolError("This thread has no row.") };
  if (node.projectId === undefined) {
    return { ok: false, result: toolError("This thread belongs to no project.") };
  }
  return { ok: true, threadId: node.id, projectId: node.projectId };
}

export function createTaskTools({
  service,
}: {
  /** Called only when a tool runs, after the tasks feature built it. */
  service: () => TaskService;
}): CanopyTool[] {
  const search = defineCanopyTool({
    name: SEARCH_TASKS_TOOL_NAME,
    label: "Search tasks",
    description:
      "Search this project's open tasks (Ready, Taken, Waiting) before filing one. Most-unblocking first.",
    args: SearchTasksArgsSchema,
    replay: "safe",
    execute: async (args, call, ports) => {
      const who = await caller(call, ports);
      if (!who.ok) return who.result;
      const tasks = service()
        .search({ projectId: who.projectId, ...args })
        .map(taskRef);
      const text = tasks.length === 0 ? "No open tasks match." : tasks.map(refLine).join("\n");
      return toolText(text, { tasks } satisfies SearchTasksResult);
    },
  });

  const file = defineCanopyTool({
    name: FILE_TASK_TOOL_NAME,
    label: "File task",
    description:
      "File a task for work found but not done now. Checks for duplicates first: on a duplicate " +
      "result, take or link a match, or call again with distinct: true and a reason. " +
      "take: true also takes the new task for this thread.",
    args: FileTaskArgsSchema,
    replay: "safe",
    execute: async (args, call, ports) => {
      const who = await caller(call, ports);
      if (!who.ok) return who.result;
      const outcome = await service().fileTask({
        requestId: requestIdOf(call),
        projectId: who.projectId,
        threadId: who.threadId,
        ...args,
      });
      if (outcome.kind === "error") return failed(outcome);
      if (outcome.kind === "duplicate") {
        const matches = outcome.matches.map((row: TaskRow) => taskRef(row));
        const [first, ...rest] = matches;
        if (first === undefined) return toolError("duplicate: no matches");
        return toolText(
          "Nothing filed. These open tasks look the same:\n" +
            matches.map(refLine).join("\n") +
            "\nTake or link one of them, or call file_task again with distinct: true and a reason.",
          { outcome: "duplicate", matches: [first, ...rest] } satisfies FileTaskResult,
        );
      }
      const task = taskRef(outcome.task);
      const taken = args.take === true ? " This thread has taken it." : "";
      return toolText(`Filed ${task.slug} (${task.state}).${taken}`, {
        outcome: "filed",
        task,
      } satisfies FileTaskResult);
    },
  });

  const link = defineCanopyTool({
    name: LINK_BLOCKER_TOOL_NAME,
    label: "Link blocker",
    description: "Record that one task waits on another (by slug). Refused if it closes a cycle.",
    args: LinkBlockerArgsSchema,
    replay: "safe",
    execute: async (args, call, ports) => {
      const who = await caller(call, ports);
      if (!who.ok) return who.result;
      const result = await service().linkBySlug({
        requestId: requestIdOf(call),
        projectId: who.projectId,
        slug: args.task,
        blockedBySlug: args.blockedBy,
      });
      if (result.kind === "error") return failed(result);
      const details = {
        task: taskRef(result.task),
        blocker: taskRef(result.blocker),
      } satisfies LinkBlockerResult;
      return toolText(
        `${details.task.slug} now waits on ${details.blocker.slug} (${details.task.state}).`,
        details,
      );
    },
  });

  const update = defineCanopyTool({
    name: UPDATE_TASK_TOOL_NAME,
    label: "Update task",
    description:
      "Update the body, kind, tags or priority of the task this thread has taken. " +
      "Set priority only when the evidence is clear; the user triages the rest.",
    args: UpdateTaskArgsSchema,
    replay: "safe",
    execute: async (args, call, ports) => {
      const who = await caller(call, ports);
      if (!who.ok) return who.result;
      const result = await service().updateTaken({
        requestId: requestIdOf(call),
        threadId: who.threadId,
        edit: args,
      });
      if (result.kind === "error") return failed(result);
      const task = taskRef(result.task);
      return toolText(`Updated ${task.slug}.`, { task } satisfies UpdateTaskResult);
    },
  });

  const take = defineCanopyTool({
    name: TAKE_TASK_TOOL_NAME,
    label: "Take task",
    description:
      "Take an open task (by slug) for this thread: this thread then works on it. One task per thread; " +
      "a task another thread holds cannot be taken.",
    args: TakeTaskArgsSchema,
    replay: "safe",
    execute: async (args, call, ports) => {
      const who = await caller(call, ports);
      if (!who.ok) return who.result;
      const tasks = service();
      await tasks.store.ready();
      const found = tasks.store.list(who.projectId).find((task) => task.slug === args.task);
      if (found === undefined) return toolError(`unknown_task: No task with slug ${args.task}`);
      const result = await tasks.takeTask({ taskId: found.id, threadId: who.threadId });
      if (result.kind === "error") return failed(result);
      const task = taskRef(result.task);
      return toolText(`This thread has taken ${task.slug}.`, { task } satisfies TakeTaskResult);
    },
  });

  return [search, file, link, update, take];
}
