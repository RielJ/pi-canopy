import type { TranscriptRow } from "@/features/chat/transcript/transcript-model";
import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";
import {
  TODO_WRITE_TOOL_NAME,
  TodoWriteArgsSchema,
} from "@pi-canopy/shared/contract/canopy-tools/todo";
import type { TodoItem } from "@pi-canopy/shared/contract/side-panel/side-panel";

/**
 * Pure: the list of the newest valid `todo_write` call in the live transcript window, or
 * undefined when the window has none. The tool fails only on invalid arguments, so the newest
 * call that parses is the saved list (the server's `latestTodosOf` uses the same rule).
 */
export function liveTodos(rows: readonly TranscriptRow[]): readonly TodoItem[] | undefined {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (row?.kind !== "assistant") continue;
    for (let j = row.parts.length - 1; j >= 0; j -= 1) {
      const part = row.parts[j];
      if (part?.type !== "toolCall" || part.name !== TODO_WRITE_TOOL_NAME) continue;
      const args = TodoWriteArgsSchema.safeParse(part.args);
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
export function isFinished(node: TreeNode): boolean {
  return node.status.kind === "done" || node.status.kind === "merged";
}

/** Pure: a head's direct children in tree-number order, for its checklist (SP-9). */
export function childrenOf(nodes: Iterable<TreeNode>, threadId: string): TreeNode[] {
  return [...nodes]
    .filter((node) => node.parentId === threadId && node.id !== threadId)
    .sort(
      (a, b) =>
        (a.number ?? Number.MAX_SAFE_INTEGER) - (b.number ?? Number.MAX_SAFE_INTEGER) ||
        a.title.localeCompare(b.title),
    );
}
