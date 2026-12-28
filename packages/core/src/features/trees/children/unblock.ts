/**
 * A blocked node that gets a message works on, so its report no longer stands: it has to report
 * again, and is reminded when it does not. A node that reported done keeps its report.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ThreadRecords } from "../records/thread-records";
import type { ChildNotes } from "./child-notes";
import { isBlocked } from "./child-state";

export function unblock(
  {
    records,
    notes,
  }: {
    readonly records: Pick<ThreadRecords, "batch" | "getThread" | "updateThread">;
    readonly notes: Pick<ChildNotes, "clear">;
  },
  threadId: ThreadId,
): void {
  const thread = records.getThread(threadId);
  if (thread === undefined || !isBlocked(thread)) return;
  records.batch(() => {
    records.updateThread({ id: threadId, patch: { reportedAt: null } });
    notes.clear(threadId);
  });
}
