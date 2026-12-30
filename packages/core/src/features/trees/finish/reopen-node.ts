/**
 * The user makes a done or dropped child active again. Its folder comes back from its branch, and
 * it gets no message: it waits for the user. What it landed stays landed, and new work lands on
 * top. A dropped draft never ran, so it goes back to waiting for its turn to start.
 *
 * That is never refused because of waits. When it leaves nodes waiting for each other for ever, a
 * lead that can take them apart is told.
 */
import { randomUUID } from "node:crypto";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ApiRouteError } from "@/app/errors";
import { conflict, notFound } from "../cards/answer-card";
import type { ChildNotes } from "../children/child-notes";
import { isOpen } from "../children/child-state";
import { byThreadId, runningLead, stuckLoops, stuckText } from "../children/paused";
import { reactivate } from "../children/reactivate";
import type { ChildScheduler } from "../children/scheduler";
import { canopyNote, idAndTitle } from "../messages/node-texts";
import { sessionError } from "../messages/send-message";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { type NodeFolders, ownWorktree } from "../sessions/node-folders";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { WorktreeCleanup } from "../worktrees/cleanup";

/** Whether canopy's records let the user reopen a node. `open`: it is open already. */
export type ReopenCheck =
  | { readonly kind: "ok"; readonly thread: ThreadRecord }
  | { readonly kind: "open" }
  | { readonly kind: "refused"; readonly error: ApiRouteError };

/** Shared by the route and the fork card's Reopen button. */
export function checkReopen(
  records: Pick<ThreadRecords, "getThread" | "getTree">,
  threadId: ThreadId,
): ReopenCheck {
  const refused = (error: ApiRouteError): ReopenCheck => ({ kind: "refused", error });
  const thread = records.getThread(threadId);
  const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
  if (thread === undefined || tree === undefined) {
    return refused(notFound(`No thread ${threadId}`));
  }
  if (thread.parentId === null) {
    return refused(conflict("This node is the head of its tree. Reopen the tree instead."));
  }
  if (tree.closed !== null) return refused(conflict("This tree is closed. Reopen it first."));
  if (records.getThread(thread.treeId)?.archived === true) {
    return refused(conflict("This tree is archived. Unarchive it first."));
  }
  if (thread.archived) return refused(conflict("This node is archived. Unarchive it first."));
  if (isOpen(thread)) return { kind: "open" };
  // Its work would land on the branch of a node that never lands.
  for (
    let above = records.getThread(thread.parentId);
    above !== undefined;
    above = above.parentId === null ? undefined : records.getThread(above.parentId)
  ) {
    if (above.lifecycle === "dropped") {
      return refused(
        conflict(`"${above.title}" above this node was dropped. Reopen that one first.`),
      );
    }
  }
  return { kind: "ok", thread };
}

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
  outbox: Pick<NodeOutbox, "between" | "post">;
  scheduler: Pick<ChildScheduler, "kick">;
  notes: Pick<ChildNotes, "clear" | "setAborted">;
  folders: Pick<NodeFolders, "folderOf">;
  cleanup: Pick<WorktreeCleanup, "whileIdle">;
}): ReopenNode {
  /** Undefined: it is open already. */
  function reopenable(threadId: ThreadId): ThreadRecord | undefined {
    const check = checkReopen(records, threadId);
    if (check.kind === "refused") throw check.error;
    return check.kind === "ok" ? check.thread : undefined;
  }

  /** One message per lead. Runs in the transaction that reopens the node. */
  function tellStuck(reopened: ThreadRecord): void {
    const members = byThreadId(records.listThreads({ treeId: reopened.treeId, archived: true }));
    const byLead = new Map<ThreadId, ThreadRecord[][]>();
    for (const loop of stuckLoops(members)) {
      // Every loop has a node that did not start, and the lead of any such node can change a wait.
      const waiting =
        loop.find(({ id }) => id === reopened.id) ??
        loop.find(({ lifecycle }) => lifecycle === "draft");
      const leadId = waiting === undefined ? undefined : runningLead(waiting, members);
      if (leadId !== undefined) byLead.set(leadId, [...(byLead.get(leadId) ?? []), loop]);
    }
    const key = randomUUID();
    for (const [leadId, loops] of byLead) {
      outbox.post({
        key: `reopen-stuck:${key}:${leadId}`,
        threadId: leadId,
        text: canopyNote(
          `The user reopened ${idAndTitle(reopened)}.\n\n${stuckText(loops, members)}`,
        ),
      });
    }
  }

  return async (threadId) => {
    const treeId = reopenable(threadId)?.treeId;
    if (treeId === undefined) return;
    await outbox.between(treeId, async () => {
      const reopened = reopenable(threadId);
      if (reopened === undefined) return;
      const undo = await reactivate(
        { records, notes, cleanup, onReactivated: () => tellStuck(reopened) },
        threadId,
      );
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
