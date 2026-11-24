/**
 * The global build queue (FR-21, spec §5.2): the session-scoped `canopy.buildQueue` document and
 * the pure rules over it. `items` are in FIFO order; a thread's 1-based index is its `Queued #n`
 * position (FR-12). A thread is queued at most once (`BuildQueueDocSchema`).
 *
 * The scheduler (`scheduler.ts`) is the only writer. These functions take plain values so the rules
 * are tested without a Harness.
 */
import { defineDoc } from "@earendil-works/pi-durable";
import type { BuildQueueDoc, BuildQueueItem } from "@pi-canopy/shared/threads/build-queue";

/** Default for `maxConcurrentBuilds` (FR-21). */
export const DEFAULT_BUILD_CAP = 2;

export const BuildQueue = defineDoc<BuildQueueDoc>({
  kind: "canopy.buildQueue",
  version: 1,
  scope: "session",
  initial: () => ({ items: [] }),
  // The queue is small and every write is a whole new value.
  checkpointWhen: () => true,
});

export type EnqueueDecision =
  /** Append the item. */
  | { readonly kind: "add" }
  /** The same request is already queued: a retried request, nothing to do. */
  | { readonly kind: "duplicate" }
  /** The thread is queued under another request. A thread is queued at most once. */
  | { readonly kind: "already_queued"; readonly requestId: string };

/** Pure: what enqueueing `item` does to `items`. */
export function enqueueDecision(
  items: readonly BuildQueueItem[],
  item: Pick<BuildQueueItem, "threadId" | "requestId">,
): EnqueueDecision {
  const queued = items.find((each) => each.threadId === item.threadId);
  if (queued === undefined) return { kind: "add" };
  return queued.requestId === item.requestId
    ? { kind: "duplicate" }
    : { kind: "already_queued", requestId: queued.requestId };
}

/** Pure: whether `threadId` has an item, queued or off-queue. */
export function isQueued(items: readonly BuildQueueItem[], threadId: string): boolean {
  return items.some((item) => item.threadId === threadId);
}

/**
 * Pure: 1-based `Queued #n` position of `threadId` among the items that wait for a slot, or null
 * when it has no item or its item is off-queue (W10.3).
 */
export function queuePosition(items: readonly BuildQueueItem[], threadId: string): number | null {
  const index = items
    .filter((item) => item.offQueue !== true)
    .findIndex((item) => item.threadId === threadId);
  return index === -1 ? null : index + 1;
}

/**
 * Pure: the items to start now, FIFO. `active` is the number of build runs that hold a slot;
 * `canStart` skips an item whose thread cannot start yet (its conversation is still busy), without
 * giving its place away. Off-queue items (W10.3) start whenever they can and use no slot.
 */
export function itemsToStart(input: {
  readonly items: readonly BuildQueueItem[];
  readonly cap: number;
  readonly active: number;
  readonly canStart: (item: BuildQueueItem) => boolean;
}): BuildQueueItem[] {
  let free = Math.max(0, input.cap - input.active);
  const picked: BuildQueueItem[] = [];
  for (const item of input.items) {
    if (!input.canStart(item)) continue;
    if (item.offQueue === true) {
      picked.push(item);
    } else if (free > 0) {
      picked.push(item);
      free -= 1;
    }
  }
  return picked;
}
