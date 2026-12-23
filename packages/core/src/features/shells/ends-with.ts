import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ThreadRecord } from "@/features/trees/records/thread-records";

type Node = Pick<ThreadRecord, "id" | "parentId" | "worktreePath">;

/**
 * The node whose worktree the shell's folder is, and the nodes above it (SH-9). Found by the path,
 * not by the node's mode: a head that went back to Discuss still has the worktree it built in.
 */
export function endsWith({
  shell: { threadId, folder },
  getThread,
}: {
  shell: { readonly threadId: ThreadId | null; readonly folder: string };
  getThread: (id: ThreadId) => Node | undefined;
}): ThreadId[] {
  const ids: ThreadId[] = [];
  let at = threadId === null ? undefined : getThread(threadId);
  while (at !== undefined) {
    if (ids.length > 0 || at.worktreePath === folder) ids.push(at.id);
    at = at.parentId === null ? undefined : getThread(at.parentId);
  }
  return ids;
}
