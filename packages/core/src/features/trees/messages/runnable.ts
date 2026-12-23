/** Whether a node can get new work from the user. */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { conflict, notFound } from "../cards/answer-card";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";

type Records = Pick<ThreadRecords, "getThread" | "getTree">;

export function threadOf(records: Records, threadId: ThreadId): ThreadRecord {
  const thread = records.getThread(threadId);
  if (thread === undefined) throw notFound(`No thread ${threadId}`);
  return thread;
}

/** The thread when it can run. */
export function runnable(records: Records, threadId: ThreadId): ThreadRecord {
  const thread = threadOf(records, threadId);
  if (records.getTree(thread.treeId)?.closed !== null) {
    throw conflict("This tree is closed. Reopen it first.");
  }
  if (thread.archived) throw conflict("This node is archived. Unarchive it first.");
  if (thread.lifecycle === "dropped") {
    throw conflict("This node was dropped. Send the message to its parent instead.");
  }
  return thread;
}
