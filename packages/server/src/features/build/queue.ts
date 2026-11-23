/**
 * The global build queue (FR-21, spec §5.2): the session-scoped `canopy.buildQueue` document and
 * the pure rules over it. `items` are in FIFO order; a thread's 1-based index is its `Queued #n`
 * position (FR-12). A thread is queued at most once (`BuildQueueDocSchema`).
 *
 * The scheduler (`scheduler.ts`) is the only writer. These functions take plain values so the rules
 * are tested without a Harness.
 */
import { defineDoc } from "@earendil-works/pi-durable";
import type { BuildQueueDoc, BuildQueueItem } from "@pi-canopy/shared";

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

/** Pure: 1-based queue position of `threadId`, or null when it is not queued. */
export function queuePosition(items: readonly BuildQueueItem[], threadId: string): number | null {
  const index = items.findIndex((item) => item.threadId === threadId);
  return index === -1 ? null : index + 1;
}

/**
 * Pure: the items to start now, FIFO. `active` is the number of build runs that hold a slot;
 * `canStart` skips an item whose thread cannot start yet (its conversation is still busy), without
 * giving its place away.
 */
export function itemsToStart(input: {
  readonly items: readonly BuildQueueItem[];
  readonly cap: number;
  readonly active: number;
  readonly canStart: (item: BuildQueueItem) => boolean;
}): BuildQueueItem[] {
  const free = Math.max(0, input.cap - input.active);
  if (free === 0) return [];
  const picked: BuildQueueItem[] = [];
  for (const item of input.items) {
    if (picked.length === free) break;
    if (input.canStart(item)) picked.push(item);
  }
  return picked;
}
