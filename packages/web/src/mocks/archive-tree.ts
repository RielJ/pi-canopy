import type { ArchivedAncestor } from "@pi-canopy/shared/contract/threads/thread-summary";
import type { ChatListItem } from "./chat-list-item";

type TreeThread = Pick<ChatListItem, "id" | "title" | "parentId" | "archived">;

/**
 * The nearest archived thread strictly above `thread`, as the server's `archivedAncestorOf` finds
 * it (spec §3). Archive hides a subtree, so a thread with one is put away.
 */
export function archivedAncestorIn(
  threads: readonly TreeThread[],
  thread: TreeThread,
): ArchivedAncestor | undefined {
  const byId = new Map(threads.map((t) => [t.id, t]));
  const seen = new Set([thread.id]);
  let parentId = thread.parentId;
  while (parentId !== null && !seen.has(parentId)) {
    const parent = byId.get(parentId);
    if (parent === undefined) return undefined;
    if (parent.archived) return { id: parent.id, title: parent.title };
    seen.add(parentId);
    parentId = parent.parentId;
  }
  return undefined;
}

/** The server's `isArchivedInTree`: the thread or any thread above it is archived. */
export function isArchivedInTree(threads: readonly TreeThread[], thread: TreeThread): boolean {
  return thread.archived || archivedAncestorIn(threads, thread) !== undefined;
}

/**
 * `row` with `archivedAncestor` when something above it is archived. Stored mock rows never carry
 * the field; it is derived on every list, as the server derives it.
 */
export function withArchivedAncestor<
  Row extends TreeThread & { archivedAncestor?: ArchivedAncestor },
>(threads: readonly TreeThread[], row: Row): Row {
  const ancestor = archivedAncestorIn(threads, row);
  return ancestor === undefined ? row : { ...row, archivedAncestor: ancestor };
}
