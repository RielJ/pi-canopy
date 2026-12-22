/**
 * Advances a tree: starts the children that are ready, sends the messages that wait, and lands and
 * marks done the children that reported and went quiet.
 */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { NodeOutbox } from "../sessions/node-outbox";
import { isReported, type SettleDeps, settleWhenQuiet } from "./settle";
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

export function createChildScheduler(
  deps: SettleDeps & { readonly outbox: NodeOutbox },
): ChildScheduler {
  const { records, outbox, log } = deps;
  let unsubscribe: (() => void) | undefined;
  let stopped = false;
  const running = new Set<Promise<void>>();
  /** The children being settled; `again` when one was asked for meanwhile. */
  const settling = new Map<ThreadId, { again: boolean }>();

  const inBackground = (work: () => Promise<void>): void => {
    // Not in the caller's stack: a harness starts a queued message right after it emits `turnEnded`.
    const task: Promise<void> = Promise.resolve()
      .then(work)
      .catch((err: unknown) => log.error({ err }, "advancing a tree failed"))
      .finally(() => running.delete(task));
    running.add(task);
  };

  async function settleOnce(threadId: ThreadId): Promise<void> {
    const settled = await settleWhenQuiet(deps, threadId);
    const thread = records.getThread(threadId);
    if (thread === undefined) return;
    // Its dependents start, and its parent may have waited for nothing else.
    if (settled === "done") kick(thread.treeId);
    if (settled === "told") await outbox.flush(thread.treeId);
  }

  /** One at a time per child: a landing must not run twice at once. */
  async function settle(threadId: ThreadId): Promise<void> {
    const current = settling.get(threadId);
    if (current !== undefined) {
      current.again = true;
      return;
    }
    const mine = { again: true };
    settling.set(threadId, mine);
    try {
      while (mine.again && !stopped) {
        mine.again = false;
        await settleOnce(threadId);
      }
    } finally {
      settling.delete(threadId);
    }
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
