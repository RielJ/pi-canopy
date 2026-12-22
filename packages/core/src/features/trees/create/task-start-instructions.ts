/**
 * What the head of a tree started on a new task is told (tracker FR-G1): search first, then take a
 * match or file the task. It goes in the system prompt, not in the first message, so the chat shows
 * only what the user wrote. The prompt is set once per session, so the text says when it ends.
 */
import type { RootTaskRequest } from "@pi-canopy/shared/tree/tree-requests";

type NewTaskKind = Extract<RootTaskRequest, { from: "new" }>["kind"];

export function taskStartInstructions(kind: NewTaskKind): string {
  const fileWith =
    kind === "auto"
      ? "with `take: true` and the kind that fits (bug, feature or question)"
      : `with \`take: true\` and \`kind: "${kind}"\``;
  return [
    "This thread starts on a task. Before other work, find or file it:",
    "1. Call `search_tasks` with words from the user's message.",
    "2. If an open task matches, call `take_task` with its slug.",
    `3. Otherwise call \`file_task\` ${fileWith}.`,
    "Once this thread has taken a task, this no longer applies.",
  ].join("\n");
}
