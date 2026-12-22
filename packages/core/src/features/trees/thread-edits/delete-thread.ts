/**
 * The user deletes a node with all below it, or with the head the whole tree. No work is lost: what
 * is uncommitted is committed to the node's branch first, and branches stay.
 *
 * The nodes are dropped before anything else, so canopy starts none of them again and a delete that
 * a crash cut off can be repeated. No message is on its way and cleanup checks none of them
 * meanwhile: it could mark a folder as kept before its work is committed.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import { badRequest, notFound } from "../cards/answer-card";
import { isOpen } from "../children/child-state";
import { isWithin } from "../children/subtree";
import type { TreeLifecycle } from "../close/lifecycle";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeRuntime } from "../sessions/node-runtime";

export type DeleteThread = (threadId: ThreadId, confirm: string) => Promise<void>;

export function createDeleteThread({
  records,
  nodes: { outbox, sessions, endWaits },
  lifecycle: { cleanup, shelve },
  log,
}: {
  records: ThreadRecords;
  nodes: Pick<NodeRuntime, "outbox" | "sessions" | "endWaits">;
  lifecycle: Pick<TreeLifecycle, "cleanup" | "shelve">;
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

  const within = ({ id: ancestorId, treeId }: ThreadRecord): ThreadRecord[] =>
    records
      .listThreads({ treeId, archived: true })
      .filter(({ id }) => isWithin({ records, id, ancestorId }));

  async function stopRun(threadId: ThreadId): Promise<void> {
    try {
      await sessions.stopRun(threadId);
    } catch (err) {
      // As for Close: a harness that does not answer must not make the node undeletable.
      log.warn({ err, threadId }, "stopping a node to delete it failed");
    }
  }

  return async (threadId, confirm) => {
    const { treeId } = confirmed(threadId, confirm);
    await outbox.between(treeId, async () => {
      const target = confirmed(threadId, confirm);
      const ids = within(target).map(({ id }) => id);
      await cleanup.whileIdle(ids, async () => {
        records.batch(() => {
          for (const { id } of within(target).filter(isOpen)) {
            records.updateThread({ id, patch: { lifecycle: "dropped" } });
          }
          endWaits(ids);
        });
        await Promise.all(ids.map(stopRun));
        const { wipCommits, worktreeFailures } = await shelve(ids);
        // Its siblings that waited for it start on this change.
        records.deleteThreads({ treeId, ids });
        log.info({ threadId, nodes: ids.length, wipCommits, worktreeFailures }, "node deleted");
      });
    });
  };
}
