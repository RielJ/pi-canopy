/**
 * When a child is done: it reported, and it is quiet. Quiet means all of these hold:
 *
 * - its session runs no turn and no background work: a node whose subagents still run is not done;
 * - no message from canopy to it waits, which would run it again;
 * - none of its own children is open: a lead waits for their reports.
 *
 * Done starts the children that waited on it in the same transaction.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { NodeSessions } from "../sessions/node-sessions";
import { isOpen } from "./child-state";
import { startReady } from "./start-ready";

/** A child that reported and is not done yet. */
export const isReported = (thread: ThreadRecord): boolean =>
  thread.parentId !== null && thread.lifecycle === "active" && thread.reportedAt !== null;

/** Marks the child done when it reported and is quiet. True when this call did so. */
export async function settleWhenQuiet({
  records,
  outbox,
  sessions,
  threadId,
}: {
  readonly records: ThreadRecords;
  readonly outbox: Pick<NodeOutbox, "isPending" | "post">;
  readonly sessions: Pick<NodeSessions, "isQuiet">;
  readonly threadId: ThreadId;
}): Promise<boolean> {
  /** The child when nothing in canopy's records holds it. */
  const releasable = (): ThreadRecord | undefined => {
    const thread = records.getThread(threadId);
    if (thread === undefined || !isReported(thread) || outbox.isPending(threadId)) return undefined;
    if (records.getTree(thread.treeId)?.closed !== null) return undefined;
    const holdsIt = records
      .listThreads({ treeId: thread.treeId, archived: true })
      .some((other) => other.parentId === threadId && isOpen(other));
    return holdsIt ? undefined : thread;
  };
  if (releasable() === undefined || !(await sessions.isQuiet(threadId))) return false;
  return records.batch(() => {
    // The records can change while the harness answers.
    const thread = releasable();
    if (thread === undefined) return false;
    records.updateThread({ id: threadId, patch: { lifecycle: "completed" } });
    startReady({ records, outbox, treeId: thread.treeId });
    return true;
  });
}
