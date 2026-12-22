/**
 * Advances a tree: starts the children that are ready, sends the messages that wait and marks the
 * children done that reported and went quiet.
 */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { NodeSessions } from "../sessions/node-sessions";
import { isReported, settleWhenQuiet } from "./settle";
import { startReady } from "./start-ready";

export interface ChildScheduler {
  /**
   * Marks the tree's ready children started and posts their briefs. For use inside a batch: call
   * `kick` once it committed.
   */
  startReady(treeId: TreeId): ThreadId[];
  /** Advances the tree without waiting for it. */
  kick(treeId: TreeId): void;
  /** The node's turn or background work ended: it may be done now. */
  wentQuiet(threadId: ThreadId): void;
  /** Kicks every open tree, for what a stopped server left behind, and each tree that reopens. */
  start(): void;
  /** Resolves when the work on its way has settled. */
  stop(): Promise<void>;
}

export function createChildScheduler({
  records,
  outbox,
  sessions,
  log,
}: {
  records: ThreadRecords;
  outbox: NodeOutbox;
  sessions: Pick<NodeSessions, "isQuiet">;
  log: Logger;
}): ChildScheduler {
  let unsubscribe: (() => void) | undefined;
  let stopped = false;
  const running = new Set<Promise<void>>();

  const inBackground = (work: () => Promise<void>): void => {
    // Not in the caller's stack: a harness starts a queued message right after it emits `turnEnded`.
    const task: Promise<void> = Promise.resolve()
      .then(work)
      .catch((err: unknown) => log.error({ err }, "advancing a tree failed"))
      .finally(() => running.delete(task));
    running.add(task);
  };

  async function settle(threadId: ThreadId): Promise<void> {
    if (stopped) return;
    const done = await settleWhenQuiet({ records, outbox, sessions, threadId });
    const thread = records.getThread(threadId);
    // Its dependents start, and its parent may have waited for nothing else.
    if (done && thread !== undefined) kick(thread.treeId);
  }

  function kick(treeId: TreeId): void {
    if (stopped) return;
    records.batch(() => startReady({ records, outbox, treeId }));
    inBackground(async () => {
      await outbox.flush(treeId);
      const reported = records.listThreads({ treeId, archived: true }).filter(isReported);
      for (const { id } of reported) await settle(id);
    });
  }

  return {
    startReady: (treeId) => startReady({ records, outbox, treeId }),
    kick,
    wentQuiet: (threadId) => inBackground(() => settle(threadId)),
    start() {
      unsubscribe ??= records.onChange((change) => {
        if (change.kind === "tree") kick(change.id);
      });
      for (const tree of records.listTrees()) kick(tree.id);
    },
    async stop() {
      stopped = true;
      unsubscribe?.();
      unsubscribe = undefined;
      await Promise.all(running);
    },
  };
}
