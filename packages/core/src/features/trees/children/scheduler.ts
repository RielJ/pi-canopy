/**
 * Advances a tree: starts the children that are ready, sends the messages that wait, lands and marks
 * done the children that reported and went quiet, and reminds the ones that did not report.
 */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import { createKeyedLock } from "@/lib/keyed-lock";
import type { Asks } from "../asks/asks";
import type { Editing } from "../editing/start-editing";
import type { OwnsCheck } from "../owns/owns-check";
import type { CutTurns } from "../sessions/cut-turns";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { NodeSessions } from "../sessions/node-sessions";
import { remindWhenQuiet } from "./remind";
import { isStarted, type SettleDeps, settleWhenQuiet } from "./settle";
import { startReady } from "./start-ready";

export interface ChildScheduler {
  /**
   * Marks the tree's ready children started and posts their briefs. For use inside a batch: call
   * `kick` once it committed.
   */
  startReady(treeId: TreeId): ThreadId[];
  /** Advances the tree without waiting for it. */
  kick(treeId: TreeId): void;
  /** Advances every open tree: a build limit may have been raised. */
  kickAll(): void;
  /** Runs `work` while the node is not being settled: its work must not land twice at once. */
  alone<T>(threadId: ThreadId, work: () => Promise<T>): Promise<T>;
  /** The node's turn or background work ended: it may be done now, or need a reminder. */
  wentQuiet(threadId: ThreadId): void;
  /**
   * Kicks every open tree, for what a stopped server left behind, and each tree that reopens.
   * Children that have not reported are attached again, and so is every node whose session the
   * harness still holds: a turn that still runs is heard and gets its canopy tools back.
   */
  start(): void;
  /** Resolves when the work on its way has settled. */
  stop(): Promise<void>;
}

export function createChildScheduler(
  deps: SettleDeps & {
    readonly outbox: NodeOutbox;
    readonly cutTurns: Pick<CutTurns, "recover">;
    readonly sessions: Pick<
      NodeSessions,
      "attachHeld" | "commandAges" | "ensureSession" | "isQuiet"
    >;
    readonly editing: Pick<Editing, "isPending" | "moveIfPending">;
    readonly owns: Pick<OwnsCheck, "check">;
    readonly asks: Pick<Asks, "chaseWhenQuiet" | "owesAnswer">;
  },
): ChildScheduler {
  const { records, outbox, sessions, editing, limitOf, owns, asks, waits, log } = deps;
  let unsubscribe: (() => void) | undefined;
  let stopped = false;
  const running = new Set<Promise<void>>();
  /** The children being settled; `again` when one was asked for meanwhile. */
  const settling = new Map<ThreadId, { again: boolean }>();
  const alone = createKeyedLock();
  /** One timer per child that waits for a command it left running. */
  const waiting = new Map<ThreadId, NodeJS.Timeout>();

  function askAgain(threadId: ThreadId, ms: number): void {
    if (stopped) return;
    clearTimeout(waiting.get(threadId));
    const timer = setTimeout(() => {
      waiting.delete(threadId);
      inBackground(() => settle(threadId));
    }, ms);
    timer.unref();
    waiting.set(threadId, timer);
  }

  const inBackground = (work: () => Promise<void>): void => {
    // Not in the caller's stack: a harness starts a queued message right after it emits `turnEnded`.
    const task: Promise<void> = Promise.resolve()
      .then(work)
      .catch((err: unknown) => log.error({ err }, "advancing a tree failed"))
      .finally(() => running.delete(task));
    running.add(task);
  };

  async function settleOnce(threadId: ThreadId): Promise<void> {
    const thread = records.getThread(threadId);
    if (thread === undefined) return;
    // First: a node that waits to move into its worktree is not done, whatever it reported.
    const moved = await editing.moveIfPending(threadId);
    if (moved === "told") await outbox.flush(thread.treeId);
    // The agents approved with the head's move waited for it.
    if (moved === "told" && threadId === thread.treeId) kick(thread.treeId);
    if (moved !== "none") return;
    // Before its work lands: after that its commits are on the branch above it too.
    await owns.check(threadId);
    // A node that owes an answer is not done, and a head can owe one too.
    if ((await asks.chaseWhenQuiet(threadId)) === "told") {
      await outbox.flush(thread.treeId);
      return;
    }
    if (outbox.releaseUpdate(threadId)) {
      await outbox.flush(thread.treeId);
      return;
    }
    const settled =
      thread.reportedAt === null
        ? await remindWhenQuiet({ ...deps, askAgain }, threadId)
        : await settleWhenQuiet(deps, threadId);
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
        await alone(threadId, () => settleOnce(threadId));
      }
    } finally {
      settling.delete(threadId);
    }
  }

  function kick(treeId: TreeId): void {
    if (stopped) return;
    records.batch(() => startReady({ records, outbox, waits, editing, limitOf, treeId }));
    inBackground(async () => {
      await outbox.flush(treeId);
      // Together: the checks of one can take minutes, and the others need not wait for them.
      await Promise.all(startedIn(treeId).map(({ id }) => settle(id)));
      // The tree's id is its head's id. No turn end comes for one that a restart cut off.
      if (asks.owesAnswer(treeId) || editing.isPending(treeId)) await settle(treeId);
    });
  }

  const startedIn = (treeId: TreeId) =>
    records.listThreads({ treeId, archived: true }).filter(isStarted);

  async function reattach(treeId: TreeId): Promise<void> {
    for (const thread of records.listThreads({ treeId, archived: true })) {
      if (stopped) return;
      const { id, sessionId, reportedAt } = thread;
      // Without a session it is not started; the outbox does that with its brief.
      if (sessionId === null) continue;
      const awaited = isStarted(thread) && reportedAt === null;
      const session = awaited ? await sessions.ensureSession(id) : await sessions.attachHeld(id);
      if (!session.ok) {
        log.warn({ threadId: id, problem: session.error.message }, "a node did not reattach");
      }
    }
  }

  return {
    startReady: (treeId) => startReady({ records, outbox, waits, editing, limitOf, treeId }),
    kick,
    kickAll() {
      for (const tree of records.listTrees()) if (tree.closed === null) kick(tree.id);
    },
    alone,
    wentQuiet: (threadId) =>
      inBackground(async () => {
        // First: a node that gets a message now is not quiet.
        await outbox.turnEnded(threadId);
        await settle(threadId);
      }),
    start() {
      unsubscribe ??= records.onChange((change) => {
        if (change.kind === "tree") kick(change.id);
      });
      for (const tree of records.listTrees()) {
        if (tree.closed !== null) {
          kick(tree.id);
          continue;
        }
        inBackground(async () => {
          // First: a node whose turn goes on is not reminded to report.
          await deps.cutTurns.recover(tree.id);
          kick(tree.id);
          await reattach(tree.id);
        });
      }
    },
    async stop() {
      stopped = true;
      for (const timer of waiting.values()) clearTimeout(timer);
      waiting.clear();
      unsubscribe?.();
      unsubscribe = undefined;
      await Promise.all(running);
    },
  };
}
