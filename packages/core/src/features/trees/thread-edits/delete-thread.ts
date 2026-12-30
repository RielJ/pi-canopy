/**
 * The user deletes a node with all below it, or with the head the whole tree. No work is lost: the
 * nodes are dropped first (`finish/drop-nodes.ts`), which leaves it on their branches. A delete that
 * a crash cut off can be repeated.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import { badRequest, notFound } from "../cards/answer-card";
import { type DropNodes, nodesWithin } from "../finish/drop-nodes";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeRuntime } from "../sessions/node-runtime";

export type DeleteThread = (args: {
  readonly threadId: ThreadId;
  readonly confirm: string;
  /** Runs in the transaction that removes the records. */
  readonly onDeleted: () => void;
}) => Promise<void>;

export function createDeleteThread({
  records,
  nodes: { outbox },
  dropNodes,
  log,
}: {
  records: ThreadRecords;
  nodes: Pick<NodeRuntime, "outbox">;
  dropNodes: DropNodes;
  log: Logger;
}): DeleteThread {
  function confirmed(threadId: ThreadId, confirm: string): ThreadRecord {
    const thread = records.getThread(threadId);
    if (thread === undefined) throw notFound(`No thread ${threadId}`);
    if (confirm !== thread.title) {
      throw badRequest(`confirm: type the title, "${thread.title}", to delete this node.`);
    }
    return thread;
  }

  return async ({ threadId, confirm, onDeleted }) => {
    const { treeId } = confirmed(threadId, confirm);
    await outbox.between(treeId, async () => {
      const ids = nodesWithin(records, confirmed(threadId, confirm)).map(({ id }) => id);
      const { wipCommits, worktreeFailures } = await dropNodes({
        targetId: threadId,
        ids,
        isDeleted: true,
        // Its siblings that waited for it start on this change.
        onShelved: () =>
          records.batch(() => {
            records.deleteThreads({ treeId, ids });
            onDeleted();
          }),
      });
      log.info({ threadId, nodes: ids.length, wipCommits, worktreeFailures }, "node deleted");
    });
  };
}
