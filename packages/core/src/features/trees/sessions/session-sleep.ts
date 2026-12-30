/**
 * Puts node sessions nobody uses to sleep, so an idle chat keeps no process. The next message opens
 * the session again (`Harness.sleep`), so nothing here has to wake one.
 *
 * A sweep takes its turn in the tree's message line: it never runs between a session opening for a
 * message and that message arriving.
 */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import type { NodeWaits } from "../cards/node-waits";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "./node-outbox";
import type { NodeSessions } from "./node-sessions";

export const SLEEP_AFTER_MS = 10 * 60_000;
const SWEEP_MS = 60_000;

export interface SessionSleep {
  /** Something happened in the node's session. */
  touch(threadId: ThreadId): void;
  /** Puts every session to sleep that has been idle long enough. Never rejects. */
  sweep(): Promise<void>;
  start(): void;
  /** Resolves when the sweep that runs has ended. */
  stop(): Promise<void>;
}

export function createSessionSleep({
  records,
  sessions,
  outbox,
  waits,
  log,
  now = Date.now,
  afterMs = SLEEP_AFTER_MS,
}: {
  records: Pick<ThreadRecords, "getThread">;
  sessions: Pick<NodeSessions, "attached" | "awaitsCommand" | "isWorking" | "sleep">;
  outbox: Pick<NodeOutbox, "between" | "isPending">;
  waits: Pick<NodeWaits, "waitOf">;
  log: Logger;
  now?: () => number;
  /** How long a session stays open with nothing happening in it. */
  afterMs?: number;
}): SessionSleep {
  /** Of the sessions that are awake; one that sleeps has none. */
  const activeAt = new Map<ThreadId, number>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let sweeping: Promise<void> | undefined;
  let stopped = false;

  const attachedByTree = (): Map<TreeId, ThreadId[]> => {
    const trees = new Map<TreeId, ThreadId[]>();
    for (const id of sessions.attached()) {
      const treeId = records.getThread(id)?.treeId;
      if (treeId !== undefined) trees.set(treeId, [...(trees.get(treeId) ?? []), id]);
    }
    return trees;
  };

  /** Sleep would end a command the node left running, and the node would never hear of it. */
  const isBusy = async (id: ThreadId): Promise<boolean> =>
    outbox.isPending(id) || (await sessions.isWorking(id)) || (await sessions.awaitsCommand(id));

  /** The nodes that work or are about to, and every node above one: its report goes there. */
  async function inUse(ids: readonly ThreadId[]): Promise<Set<ThreadId>> {
    const used = new Set<ThreadId>();
    for (const id of ids) {
      if (!(await isBusy(id))) continue;
      for (let at: ThreadId | null = id; at !== null && !used.has(at);) {
        used.add(at);
        at = records.getThread(at)?.parentId ?? null;
      }
    }
    return used;
  }

  /** A session first seen here counts as active now: it was just opened, or the server was. */
  function idleSince(id: ThreadId): number {
    const at = activeAt.get(id) ?? now();
    activeAt.set(id, at);
    return at;
  }

  async function sweepTree(ids: readonly ThreadId[]): Promise<void> {
    const used = await inUse(ids);
    for (const id of ids) {
      if (stopped) return;
      if (used.has(id) || waits.waitOf(id)?.kind === "user") {
        activeAt.set(id, now());
        continue;
      }
      if (now() - idleSince(id) < afterMs) continue;
      if (await sessions.sleep(id)) activeAt.delete(id);
    }
  }

  async function sweepAll(): Promise<void> {
    const trees = attachedByTree();
    const attached = new Set([...trees.values()].flat());
    for (const id of activeAt.keys()) if (!attached.has(id)) activeAt.delete(id);
    await Promise.all(
      [...trees].map(([treeId, ids]) =>
        outbox
          .between(treeId, () => sweepTree(ids))
          .catch((error: unknown) =>
            log.warn({ err: error, treeId }, "idle sessions were not put to sleep"),
          ),
      ),
    );
  }

  /** One at a time: a sweep can wait long for a tree that starts its sessions. */
  function sweep(): Promise<void> {
    sweeping ??= sweepAll().finally(() => {
      sweeping = undefined;
    });
    return sweeping;
  }

  return {
    touch: (threadId) => void activeAt.set(threadId, now()),
    sweep,
    start() {
      timer ??= setInterval(() => void sweep(), SWEEP_MS);
      timer.unref();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      await sweeping;
    },
  };
}
