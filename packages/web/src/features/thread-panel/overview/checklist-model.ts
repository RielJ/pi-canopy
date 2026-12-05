import type { TranscriptRow } from "@/features/chat/transcript/transcript-model";
import type { GraphNode } from "@pi-canopy/shared/api/views";
import {
  TODO_WRITE_TOOL_NAME,
  TodoWriteArgsSchema,
  type TodoItem,
} from "@pi-canopy/shared/todos/todo";

/**
 * Pure: the list of the newest valid `todo_write` call in the live transcript window, or
 * undefined when the window has none. The tool fails only on invalid arguments, so the newest
 * call that parses is the saved list (the server's `latestTodosOf` uses the same rule).
 */
export function liveTodos(rows: readonly TranscriptRow[]): readonly TodoItem[] | undefined {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (row?.kind !== "assistant") continue;
    for (let j = row.message.content.length - 1; j >= 0; j -= 1) {
      const part = row.message.content[j];
      if (part?.type !== "toolCall" || part.name !== TODO_WRITE_TOOL_NAME) continue;
      const args = TodoWriteArgsSchema.safeParse(part.arguments);
      if (args.success) return args.data.items;
    }
  }
  return undefined;
}

/**
 * Pure: the build node's checklist (SP-9). The live window is the newest part of the transcript,
 * so a call there beats the stats, which read the whole history but only refetch after a turn.
 */
export function checklistOf(
  live: readonly TodoItem[] | undefined,
  stored: readonly TodoItem[] | null | undefined,
): readonly TodoItem[] {
  return live ?? stored ?? [];
}

/** A child counts as finished once it is done or merged. */
export function isFinished(node: GraphNode): boolean {
  return node.status.kind === "done" || node.status.kind === "merged";
}

/** Pure: a head's direct children in tree-number order, for its checklist (SP-9). */
export function childrenOf(nodes: Iterable<GraphNode>, threadId: string): GraphNode[] {
  return [...nodes]
    .filter((node) => node.parentId === threadId && node.id !== threadId)
    .sort(
      (a, b) =>
        (a.number ?? Number.MAX_SAFE_INTEGER) - (b.number ?? Number.MAX_SAFE_INTEGER) ||
        a.title.localeCompare(b.title),
    );
}
