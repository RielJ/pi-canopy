/**
 * Makes a done node active again, because new work reached it. It has to report again, so its new
 * work lands. The done nodes above it are active again too, with the report they gave: each is done
 * once the work below it is, and lands what it got.
 *
 * Do this before the node's session is opened: cleanup removes the worktree of a done node.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { ChildNotes } from "./child-notes";

/** Returns what undoes it, for work that did not reach the node after all. */
export function reactivate(
  {
    records,
    notes,
  }: {
    readonly records: ThreadRecords;
    readonly notes: Pick<ChildNotes, "clear">;
  },
  threadId: ThreadId,
): () => void {
  const done: ThreadRecord[] = [];
  const seen = new Set<ThreadId>();
  for (
    let node = records.getThread(threadId);
    node !== undefined && !seen.has(node.id);
    node = node.parentId === null ? undefined : records.getThread(node.parentId)
  ) {
    seen.add(node.id);
    if (node.lifecycle === "completed") done.push(node);
  }
  records.batch(() => {
    for (const { id } of done) {
      records.updateThread({
        id,
        patch:
          id === threadId ? { lifecycle: "active", reportedAt: null } : { lifecycle: "active" },
      });
      notes.clear(id);
    }
  });
  return () =>
    records.batch(() => {
      for (const { id, lifecycle, reportedAt } of done) {
        if (records.getThread(id)?.lifecycle !== "active") continue;
        records.updateThread({ id, patch: { lifecycle, reportedAt } });
      }
    });
}
