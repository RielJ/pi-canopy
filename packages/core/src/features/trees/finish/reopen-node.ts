/**
 * The user makes a done or dropped child active again. Its folder comes back from its branch, and
 * it gets no message: it waits for the user. What it landed stays landed, and new work lands on
 * top. A dropped draft never ran, so it goes back to waiting for its turn to start.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { conflict, notFound } from "../cards/answer-card";
import type { ChildNotes } from "../children/child-notes";
import { isOpen } from "../children/child-state";
import { reactivate } from "../children/reactivate";
import type { ChildScheduler } from "../children/scheduler";
import { sessionError } from "../messages/send-message";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { type NodeFolders, ownWorktree } from "../sessions/node-folders";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { WorktreeCleanup } from "../worktrees/cleanup";

export type ReopenNode = (threadId: ThreadId) => Promise<void>;

export function createReopenNode({
  records,
  outbox,
  scheduler,
  notes,
  folders,
  cleanup,
}: {
  records: ThreadRecords;
  outbox: Pick<NodeOutbox, "between">;
  scheduler: Pick<ChildScheduler, "kick">;
  notes: Pick<ChildNotes, "clear" | "setAborted">;
  folders: Pick<NodeFolders, "folderOf">;
  cleanup: Pick<WorktreeCleanup, "whileIdle">;
}): ReopenNode {
  /** Undefined: it is open already. */
  function reopenable(threadId: ThreadId): ThreadRecord | undefined {
    const thread = records.getThread(threadId);
    const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
    if (thread === undefined || tree === undefined) throw notFound(`No thread ${threadId}`);
    if (thread.parentId === null) {
      throw conflict("This node is the head of its tree. Reopen the tree instead.");
    }
    if (tree.closed !== null) throw conflict("This tree is closed. Reopen it first.");
    if (records.getThread(thread.treeId)?.archived === true) {
      throw conflict("This tree is archived. Unarchive it first.");
    }
    if (thread.archived) throw conflict("This node is archived. Unarchive it first.");
    if (isOpen(thread)) return undefined;
    // Its work would land on the branch of a node that never lands.
    for (
      let above = records.getThread(thread.parentId);
      above !== undefined;
      above = above.parentId === null ? undefined : records.getThread(above.parentId)
    ) {
      if (above.lifecycle === "dropped") {
        throw conflict(`"${above.title}" above this node was dropped. Reopen that one first.`);
      }
    }
    return thread;
  }

  return async (threadId) => {
    const treeId = reopenable(threadId)?.treeId;
    if (treeId === undefined) return;
    await outbox.between(treeId, async () => {
      if (reopenable(threadId) === undefined) return;
      const undo = await reactivate({ records, notes, cleanup }, threadId);
      const thread = records.getThread(threadId);
      const tree = records.getTree(treeId);
      if (thread?.lifecycle !== "active" || tree === undefined) return;
      // It waits for the user, like a node the user stopped: no reminder to report.
      notes.setAborted(threadId, true);
      if (ownWorktree(thread) === null) return;
      const folder = await folders.folderOf(thread, tree.repo);
      if (folder.ok) return;
      undo();
      throw sessionError({ kind: "worktree_failed", message: folder.error });
    });
    scheduler.kick(treeId);
  };
}
