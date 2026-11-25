/**
 * Tracker FR-G1: a root started on a new task ("New root" with a task kind) gets this prompt
 * section until it takes a task. It tells the agent to search first, then take a match or file
 * the task with `take: true`. It is a section, not text in the user message, so the transcript
 * shows only what the user wrote.
 *
 * Byte stability: the text depends only on the row's `taskStart` and `taskId`, so it renders the
 * same bytes on every request until the take, then renders nothing.
 */
import { type PromptSection, section } from "@earendil-works/pi-durable";
import type { TaskKind } from "@pi-canopy/shared/tasks/task";
import {
  FILE_TASK_TOOL_NAME,
  SEARCH_TASKS_TOOL_NAME,
  TAKE_TASK_TOOL_NAME,
} from "@pi-canopy/shared/tasks/task-tools";
import { StoredThreadDocSchema, ThreadDocs } from "@/features/threads/thread-docs";

/** Durable section keys match `/^[a-z][a-z0-9_-]*$/`. */
export const TASK_START_SECTION_KEY = "canopy_task_start";

/** Pure: the instruction for a root started on a new task of `kind`. */
export function renderTaskStart(kind: TaskKind | "auto"): string {
  const fileWith =
    kind === "auto"
      ? "with `take: true` and the kind that fits (bug, feature or question)"
      : `with \`take: true\` and \`kind: "${kind}"\``;
  return [
    "This thread starts on a task. Before other work, find or file it:",
    `1. Call \`${SEARCH_TASKS_TOOL_NAME}\` with words from the user's message.`,
    `2. If an open task matches, call \`${TAKE_TASK_TOOL_NAME}\` with its slug.`,
    `3. Otherwise call \`${FILE_TASK_TOOL_NAME}\` ${fileWith}.`,
  ].join("\n");
}

export function createTaskStartSection(): PromptSection {
  return section(TASK_START_SECTION_KEY, async (input, context) => {
    const parsed = StoredThreadDocSchema.safeParse(
      await input.read.snapshot(ThreadDocs, String(input.conversationId), context),
    );
    if (!parsed.success) return undefined;
    const { taskStart, taskId } = parsed.data;
    if (taskStart === undefined || taskId !== undefined) return undefined;
    return renderTaskStart(taskStart);
  });
}
