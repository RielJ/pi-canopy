/**
 * Drops nodes without losing work: their runs stop, what is uncommitted is committed to each node's
 * branch, the folders go and the branches stay. A delete drops the same way, then removes the
 * records.
 *
 * The nodes are dropped before anything else, so canopy starts none of them again and work that a
 * crash cut off can be repeated. No message is on its way and cleanup checks none of them
 * meanwhile: it could mark a folder as kept before its work is committed.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { DropRequest } from "@pi-canopy/shared/threads/thread-requests";
import type { Logger } from "pino";
import { conflict, notFound } from "../cards/answer-card";
import { isOpen } from "../children/child-state";
import { markDropped } from "../children/mark-dropped";
import { isWithin } from "../children/subtree";
import type { TreeLifecycle } from "../close/lifecycle";
import { canopyNote, nodeName } from "../messages/node-texts";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeRuntime } from "../sessions/node-runtime";
import type { Shelved } from "../worktrees/shelve-worktrees";

/** The node and every node below it. */
export const nodesWithin = (
  records: Pick<ThreadRecords, "getThread" | "listThreads">,
  { id: ancestorId, treeId }: ThreadRecord,
): ThreadRecord[] =>
  records
    .listThreads({ treeId, archived: true })
    .filter(({ id }) => isWithin({ records, id, ancestorId }));

/** Call it inside the outbox's `between`. */
export type DropNodes = (args: {
  /** A finished one among them only has its folder put away. */
  readonly ids: readonly ThreadId[];
  /** Runs in the transaction that drops them, after they are dropped. */
  readonly onDropped?: () => void;
  /** Runs when their work is on their branches, before cleanup checks them again. */
  readonly onShelved?: () => void;
}) => Promise<Shelved>;

export function createDropNodes({
  records,
  nodes: { sessions, endWaits },
  lifecycle: { cleanup, shelve },
  log,
}: {
  records: ThreadRecords;
  nodes: Pick<NodeRuntime, "sessions" | "endWaits">;
  lifecycle: Pick<TreeLifecycle, "cleanup" | "shelve">;
  log: Logger;
}): DropNodes {
  async function stopRun(threadId: ThreadId): Promise<void> {
    try {
      await sessions.stopRun(threadId);
    } catch (err) {
      // As for Close: a harness that does not answer must not make the node undroppable.
      log.warn({ err, threadId }, "stopping a node to drop it failed");
    }
  }

  return ({ ids, onDropped, onShelved }) =>
    cleanup.whileIdle(ids, async () => {
      records.batch(() => {
        const open = ids.flatMap((id) => {
          const thread = records.getThread(id);
          return thread !== undefined && isOpen(thread) ? [thread] : [];
        });
        markDropped(records, open);
        endWaits(ids);
        onDropped?.();
      });
      await Promise.all(ids.map(stopRun));
      const shelved = await shelve(ids);
      onShelved?.();
      return shelved;
    });
}

export type DropNode = (threadId: ThreadId, request: DropRequest) => Promise<void>;

/** The user drops a node with everything open below it. */
export function createDropNode({
  records,
  nodes: { outbox, scheduler },
  dropNodes,
  log,
}: {
  records: ThreadRecords;
  nodes: Pick<NodeRuntime, "outbox" | "scheduler">;
  dropNodes: DropNodes;
  log: Logger;
}): DropNode {
  /** Undefined: it is dropped already. */
  function droppable(threadId: ThreadId): (ThreadRecord & { parentId: ThreadId }) | undefined {
    const thread = records.getThread(threadId);
    if (thread === undefined) throw notFound(`No thread ${threadId}`);
    const { parentId } = thread;
    if (parentId === null) {
      throw conflict("This node is the head of its tree. Close the tree instead.");
    }
    if (thread.lifecycle === "dropped") return undefined;
    if (records.getTree(thread.treeId)?.closed !== null) {
      throw conflict("This tree is closed. Reopen it first.");
    }
    if (!isOpen(thread)) throw conflict("This node is done, so there is nothing to drop.");
    return { ...thread, parentId };
  }

  return async (threadId, { requestId, reason }) => {
    const treeId = droppable(threadId)?.treeId;
    if (treeId === undefined) return;
    await outbox.between(treeId, async () => {
      const target = droppable(threadId);
      if (target === undefined) return;
      const ids = nodesWithin(records, target)
        .filter(isOpen)
        .map(({ id }) => id);
      const others = ids.length - 1;
      const { wipCommits, worktreeFailures } = await dropNodes({
        ids,
        onDropped() {
          outbox.post({
            key: `drop:${threadId}:${requestId}`,
            threadId: target.parentId,
            text: canopyNote(
              `The user dropped ${nodeName(target)}` +
                `${others > 0 ? ` and ${others} node(s) below it` : ""}.` +
                (reason === undefined ? "" : `\n\nWhy: ${reason}`),
            ),
          });
          // What waited on them starts, as after `remove_node`.
          scheduler.startReady(treeId);
        },
      });
      log.info({ threadId, nodes: ids.length, wipCommits, worktreeFailures }, "node dropped");
    });
    scheduler.kick(treeId);
  };
}
