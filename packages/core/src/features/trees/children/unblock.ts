/**
 * A blocked node that gets a message works on, so its report no longer stands: it has to report
 * again, and is reminded when it does not. A node that reported done keeps its report, unless the
 * message changes its brief: it can have reported on the old one while the new one waited.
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
  { threadId, isNewBrief }: { readonly threadId: ThreadId; readonly isNewBrief: boolean },
): void {
  const thread = records.getThread(threadId);
  if (thread === undefined) return;
  const isOutdated = isNewBrief && thread.lifecycle === "active" && thread.reportedAt !== null;
  if (!isOutdated && !isBlocked(thread)) return;
  records.batch(() => {
    records.updateThread({ id: threadId, patch: { reportedAt: null } });
    notes.clear(threadId);
  });
}
