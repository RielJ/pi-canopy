/** Advances a tree: starts the children that are ready and sends the messages that wait. */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import { startReady } from "./start-ready";

export interface ChildScheduler {
  /**
   * Marks the tree's ready children started and posts their briefs. For use inside a batch: call
   * `kick` once it committed.
   */
  startReady(treeId: TreeId): ThreadId[];
  /** Starts what is ready and sends what is posted, without waiting for either. */
  kick(treeId: TreeId): void;
  /** Kicks every open tree, for what a stopped server left behind, and each tree that reopens. */
  start(): void;
  stop(): void;
}

export function createChildScheduler({
  records,
  outbox,
}: {
  records: ThreadRecords;
  outbox: NodeOutbox;
}): ChildScheduler {
  let unsubscribe: (() => void) | undefined;
  const ready = (treeId: TreeId) => startReady({ records, outbox, treeId });
  const kick = (treeId: TreeId): void => {
    records.batch(() => ready(treeId));
    void outbox.flush(treeId);
  };
  return {
    startReady: ready,
    kick,
    start() {
      unsubscribe ??= records.onChange((change) => {
        if (change.kind === "tree") kick(change.id);
      });
      for (const tree of records.listTrees()) kick(tree.id);
    },
    stop() {
      unsubscribe?.();
      unsubscribe = undefined;
    },
  };
}
