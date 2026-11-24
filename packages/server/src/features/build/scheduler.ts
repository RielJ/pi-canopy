/**
 * The build scheduler (FR-21, AC-5): one global FIFO queue with a global cap on concurrent build
 * runs and an optional lower limit per project (loop factory FR-Q1, FR-Q2; `itemsToStart`).
 *
 * - The queue is the `canopy.buildQueue` session document, so it survives a restart. This module is
 *   its only writer; `items` mirrors the committed value and is re-read after every write.
 * - A build holds a slot from its launch until the feature calls `release` (its run ended), and a
 *   build run that was already going at boot (a resumed run) holds one through `runningBuilds`.
 *   Off-queue builds (W10.3) hold none: their items start past the cap, and `runningBuilds` marks
 *   their runs.
 * - `pump` starts queued items while slots are free. Calls are serialized: a pump requested while
 *   one runs makes that one go around again, so no request is lost and no two launches race.
 * - `launch` removes the item from the queue in the same commit that submits the run
 *   (`removeInTx`), so a crash leaves either the item queued or the run admitted, never neither.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import type { BuildQueueItem } from "@pi-canopy/shared/threads/build-queue";
import type { Logger } from "pino";
import {
  BuildQueue,
  DEFAULT_BUILD_LIMITS,
  enqueueDecision,
  isQueued,
  itemsToStart,
  queuePosition,
  type BuildLimits,
  type ProjectOf,
} from "./queue";

export type LaunchOutcome =
  /** The run was submitted; the slot is held until `release`. */
  | { readonly kind: "started" }
  /** The item left the queue without a run (the thread is gone, a merge conflict, a failure). */
  | { readonly kind: "removed" };

export type EnqueueResult =
  /** `position` is null for an off-queue item (W10.3). */
  | { readonly kind: "queued"; readonly position: number | null }
  | { readonly kind: "duplicate" }
  | { readonly kind: "already_queued" };

export type BuildScheduler = {
  /** Load the committed queue. Call before anything else. */
  load(): Promise<void>;
  /**
   * Queue a build. Idempotent on `requestId`: a retried request adds nothing. `within` runs in the
   * same commit, only when the item is added.
   */
  enqueue(item: BuildQueueItem, within?: (tx: Tx) => Promise<void>): Promise<EnqueueResult>;
  /**
   * Take a thread out of the queue (Drop, Delete, Cancel). No-op, and `within` does not run, when it
   * is not queued. `within` runs in the removing commit.
   */
  remove(threadId: string, within?: (tx: Tx) => Promise<void>): Promise<void>;
  /** 1-based `Queued #n` position, or null (not queued, or off-queue). */
  position(threadId: string): number | null;
  /** Whether the thread has an item waiting, queued or off-queue. */
  has(threadId: string): boolean;
  /** The thread's run ended: free its slot and start what fits. */
  release(threadId: string): void;
  /** Start queued items while slots are free. Resolves when this pump finished. */
  pump(): Promise<void>;
  /** `pump` without waiting; a failure is logged. */
  kick(): void;
  /** Number of slots in use; off-queue builds use none. */
  active(): number;
  /** Threads whose build runs hold a slot now. */
  running(): readonly string[];
  /** Threads in queue order. */
  queued(): readonly string[];
};

export function createBuildScheduler({
  harness,
  context,
  log,
  limits = () => DEFAULT_BUILD_LIMITS,
  projectOf = () => undefined,
  runningBuilds,
  canStart,
  launch,
  positionsChanged,
}: {
  harness: Harness;
  context: Context;
  log: Logger;
  /** Read at every pump, so a settings change applies to the next start. Default: cap 2, no project limits. */
  limits?: () => BuildLimits;
  /** Default: every thread is in one bucket with no project limit. */
  projectOf?: ProjectOf;
  /**
   * Build runs in progress (the run tracker's view; covers resumed runs). An off-queue run holds no
   * slot.
   */
  runningBuilds: () => Iterable<{ readonly threadId: string; readonly offQueue: boolean }>;
  /** False while the thread's conversation is busy: its item waits without losing its place. */
  canStart: (threadId: string) => boolean;
  /** Start one item. Must call `removeInTx` in the commit that submits the run. */
  launch: (item: BuildQueueItem, removeInTx: (tx: Tx) => Promise<void>) => Promise<LaunchOutcome>;
  /** Threads whose `Queued #n` position changed (added, moved, or removed). */
  positionsChanged: (threadIds: readonly string[]) => void;
}): BuildScheduler {
  let items: readonly BuildQueueItem[] = [];
  /** Launched and not yet released, with whether the launch was off-queue. */
  const holding = new Map<string, boolean>();
  let pumping: Promise<void> | undefined;
  let again = false;

  function slotHolders(): Set<string> {
    const busy = new Set<string>();
    for (const [threadId, offQueue] of holding) if (!offQueue) busy.add(threadId);
    for (const run of runningBuilds()) {
      // A launch this process made decides, so an off-queue run is never counted.
      if (!run.offQueue && holding.get(run.threadId) !== true) busy.add(run.threadId);
    }
    return busy;
  }

  function mirror(next: readonly BuildQueueItem[]): void {
    const before = items;
    items = next;
    const changed = new Set<string>();
    for (const item of [...before, ...next]) {
      if (queuePosition(before, item.threadId) !== queuePosition(next, item.threadId)) {
        changed.add(item.threadId);
      }
    }
    if (changed.size > 0) positionsChanged([...changed]);
  }

  async function refresh(): Promise<void> {
    const doc = await harness.snapshot(BuildQueue, context);
    mirror(doc?.items ?? []);
  }

  async function removeInTx(tx: Tx, threadId: string): Promise<void> {
    const queue = await tx.doc(BuildQueue);
    const index = queue.items.findIndex((item) => item.threadId === threadId);
    if (index !== -1) queue.items.splice(index, 1);
  }

  async function pumpOnce(): Promise<void> {
    const picked = itemsToStart({
      items,
      limits: limits(),
      active: slotHolders(),
      projectOf,
      canStart: (item) => !holding.has(item.threadId) && canStart(item.threadId),
    });
    for (const item of picked) {
      holding.set(item.threadId, item.offQueue === true);
      let outcome: LaunchOutcome;
      try {
        outcome = await launch(item, (tx) => removeInTx(tx, item.threadId));
      } catch (err) {
        // Kept queued: the next pump (a run ending, a new item, the next boot) tries again.
        holding.delete(item.threadId);
        log.error({ err, threadId: item.threadId }, "could not start a build");
        continue;
      } finally {
        await refresh();
      }
      if (outcome.kind === "removed") holding.delete(item.threadId);
    }
  }

  function pump(): Promise<void> {
    if (pumping !== undefined) {
      again = true;
      return pumping;
    }
    pumping = (async () => {
      try {
        do {
          again = false;
          await pumpOnce();
        } while (again);
      } finally {
        pumping = undefined;
      }
    })();
    return pumping;
  }

  /** A pump nobody awaits: a failure (the Harness closing under it) is logged, not thrown. */
  function kick(): void {
    pump().catch((err: unknown) => log.error({ err }, "build queue pump failed"));
  }

  return {
    load: refresh,
    async enqueue(item, within) {
      const result = await harness.commit(async (tx): Promise<EnqueueResult> => {
        const queue = await tx.doc(BuildQueue);
        const decision = enqueueDecision(queue.items, item);
        if (decision.kind === "duplicate") return { kind: "duplicate" };
        if (decision.kind === "already_queued") return { kind: "already_queued" };
        queue.items.push({ ...item });
        await within?.(tx);
        return { kind: "queued", position: queuePosition(queue.items, item.threadId) };
      }, context);
      await refresh();
      return result;
    },
    async remove(threadId, within) {
      if (!isQueued(items, threadId)) return;
      await harness.commit(async (tx) => {
        await removeInTx(tx, threadId);
        await within?.(tx);
      }, context);
      await refresh();
      kick();
    },
    position: (threadId) => queuePosition(items, threadId),
    has: (threadId) => isQueued(items, threadId),
    release(threadId) {
      holding.delete(threadId);
      kick();
    },
    pump,
    kick,
    active: () => slotHolders().size,
    running: () => [...slotHolders()],
    queued: () => items.map((item) => item.threadId),
  };
}
