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
import type { AfterDrop, DropRequest } from "@pi-canopy/shared/threads/thread-requests";
import type { Logger } from "pino";
import { conflict, notFound } from "../cards/answer-card";
import { isOpen } from "../children/child-state";
import { type Dropped, markDropped, tellPausedLeads } from "../children/mark-dropped";
import { isWithin } from "../children/subtree";
import type { TreeLifecycle } from "../close/lifecycle";
import { canopyNote, idAndTitle, nodeName } from "../messages/node-texts";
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
  readonly targetId: ThreadId;
  /** The target and what is below it. A finished one only has its folder put away. */
  readonly ids: readonly ThreadId[];
  /** For the nodes after the target. */
  readonly after?: AfterDrop | undefined;
  /** Their records go once they are dropped. */
  readonly isDeleted?: boolean;
  /** Runs in the transaction that drops them, after they are dropped. */
  readonly onDropped?: (dropped: Dropped) => void;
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

  return ({ targetId, ids, after, isDeleted, onDropped, onShelved }) =>
    cleanup.whileIdle(ids, async () => {
      records.batch(() => {
        const open = ids.flatMap((id) => {
          const thread = records.getThread(id);
          return thread !== undefined && isOpen(thread) ? [thread] : [];
        });
        const target = records.getThread(targetId);
        const dropped =
          target === undefined || open.length === 0
            ? undefined
            : markDropped(records, { target, within: open, after, isDeleted });
        // The nodes after it never ran, so no run or folder of theirs is left to put away.
        endWaits([...new Set([...ids, ...(dropped?.nodes ?? []).map(({ id }) => id)])]);
        if (dropped !== undefined) onDropped?.(dropped);
      });
      await Promise.all(ids.map(stopRun));
      const shelved = await shelve(ids);
      onShelved?.();
      return shelved;
    });
}

/** What the user chose for the nodes after the dropped one. */
function afterDropText(
  after: AfterDrop,
  { kept }: Dropped,
  later: readonly ThreadRecord[],
): string {
  const names = (nodes: readonly ThreadRecord[]) => nodes.map(idAndTitle).join(", ");
  switch (after) {
    case "stay":
      return "They chose that the nodes after it keep their place.";
    case "up":
      return "They chose that the nodes after it take its place.";
    case "drop":
      return (
        "They chose to drop the nodes after it too" +
        `${later.length === 0 ? ", but none could be" : `: ${names(later)}`}.` +
        (kept.length === 0 ? "" : ` These stay, because their work has started: ${names(kept)}.`)
      );
    default: {
      const _exhaustive: never = after;
      return _exhaustive;
    }
  }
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

  return async (threadId, { requestId, reason, after = "stay" }) => {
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
        targetId: threadId,
        ids,
        after,
        onDropped(dropped) {
          const key = `${threadId}:${requestId}`;
          const paused = tellPausedLeads(outbox, {
            dropped,
            target,
            readerId: target.parentId,
            key,
          });
          const lines = [
            `The user dropped ${nodeName(target)}` +
              `${others > 0 ? ` and ${others} node(s) below it` : ""}. ` +
              afterDropText(after, dropped, dropped.nodes.slice(ids.length)),
            ...(reason === undefined ? [] : [`Why: ${reason}`]),
            ...(paused === undefined ? [] : [paused]),
          ];
          outbox.post({
            key: `drop:${key}`,
            threadId: target.parentId,
            text: canopyNote(lines.join("\n\n")),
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
