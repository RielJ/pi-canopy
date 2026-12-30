/** `POST /threads/:id/place`: the user moves a node that has not started ("Move after…"). */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { MoveThreadRequest } from "@pi-canopy/shared/threads/thread-requests";
import { conflict, notFound } from "../cards/answer-card";
import { moveNode } from "../children/move-place";
import type { ChildScheduler } from "../children/scheduler";
import type { ThreadRecords } from "../records/thread-records";

export type MoveThread = (threadId: ThreadId, body: MoveThreadRequest) => Promise<void>;

export function createMoveThread({
  records,
  scheduler,
}: {
  records: ThreadRecords;
  scheduler: Pick<ChildScheduler, "kick">;
}): MoveThread {
  return async (threadId, { to, only }) => {
    const thread = records.getThread(threadId);
    if (thread === undefined) throw notFound(`No thread ${threadId}`);
    if (records.getTree(thread.treeId)?.closed !== null) {
      throw conflict("This tree is closed. Reopen it first.");
    }
    const moved = moveNode(records, { targetId: threadId, to, only: only === true });
    if (!moved.ok) throw conflict(moved.error);
    scheduler.kick(thread.treeId);
  };
}
