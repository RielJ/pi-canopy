/**
 * Makes a done node active again, because new work reached it. It has to report again, so its new
 * work lands. The done nodes above it are active again too, with the report they gave: each is done
 * once the work below it is, and lands what it got.
 *
 * A dropped node comes back the same way when the user reopens it; one that never started is a draft
 * again.
 *
 * Do this before the node's session is opened. It waits for cleanup, which removes the worktree of a
 * done node and would otherwise take the folder from under the session.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { WorktreeCleanup } from "../worktrees/cleanup";
import type { ChildNotes } from "./child-notes";

/** The node when it is done or dropped, and the nodes above it that are done. */
function doneFrom(records: ThreadRecords, threadId: ThreadId): ThreadRecord[] {
  const done: ThreadRecord[] = [];
  const seen = new Set<ThreadId>();
  for (
    let node = records.getThread(threadId);
    node !== undefined && !seen.has(node.id);
    node = node.parentId === null ? undefined : records.getThread(node.parentId)
  ) {
    seen.add(node.id);
    const isDropped = node.id === threadId && node.lifecycle === "dropped";
    if (node.lifecycle === "completed" || isDropped) done.push(node);
  }
  return done;
}

/** Resolves to what undoes it, for work that did not reach the node after all. */
export async function reactivate(
  {
    records,
    notes,
    cleanup,
    onReactivated,
  }: {
    readonly records: ThreadRecords;
    readonly notes: Pick<ChildNotes, "clear">;
    readonly cleanup: Pick<WorktreeCleanup, "whileIdle">;
    /** Runs in the transaction that makes them active, after they are. */
    readonly onReactivated?: () => void;
  },
  threadId: ThreadId,
): Promise<() => void> {
  const ids = doneFrom(records, threadId).map(({ id }) => id);
  const done = await cleanup.whileIdle(ids, () => {
    // Read again: a node can be removed while a check ends.
    const current = doneFrom(records, threadId).filter(({ id }) => ids.includes(id));
    records.batch(() => {
      for (const { id, lifecycle, sessionId } of current) {
        const isUnstarted = lifecycle === "dropped" && sessionId === null;
        records.updateThread({
          id,
          patch: {
            lifecycle: isUnstarted ? "draft" : "active",
            ...(id === threadId ? { reportedAt: null, pendingCompletion: null } : {}),
          },
        });
        notes.clear(id);
      }
      onReactivated?.();
    });
    return current;
  });
  return () =>
    records.batch(() => {
      for (const { id, lifecycle, reportedAt, pendingCompletion } of done) {
        if (records.getThread(id)?.lifecycle !== "active") continue;
        records.updateThread({ id, patch: { lifecycle, reportedAt, pendingCompletion } });
      }
    });
}
