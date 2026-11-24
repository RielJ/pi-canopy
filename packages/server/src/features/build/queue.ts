/**
 * The global build queue (FR-21, spec §5.2): the session-scoped `canopy.buildQueue` document and
 * the pure rules over it. `items` are in FIFO order; a thread's 1-based index is its `Queued #n`
 * position (FR-12). A thread is queued at most once (`BuildQueueDocSchema`).
 *
 * Slots are two-level (loop factory FR-Q1, FR-Q2): one global cap across all projects, and an
 * optional lower limit per project. Threads with no project share one bucket with no project limit.
 *
 * The scheduler (`scheduler.ts`) is the only writer. These functions take plain values so the rules
 * are tested without a Harness.
 */
import { defineDoc } from "@earendil-works/pi-durable";
import type { BuildQueueDoc, BuildQueueItem } from "@pi-canopy/shared/threads/build-queue";

/** Default for `maxConcurrentBuilds` (FR-21). */
export const DEFAULT_BUILD_CAP = 2;

/** The slot limits, read at every pump so a settings change applies to the next start. */
export type BuildLimits = {
  /** Build runs that execute at once across all projects (FR-Q1). */
  readonly globalCap: number;
  /** A project's own `buildLimit` (FR-Q2), or undefined for none. Capped by `globalCap`. */
  projectLimit(projectId: string): number | undefined;
};

/** Global cap 2, no project limits: the limits until project settings are wired. */
export const DEFAULT_BUILD_LIMITS: BuildLimits = {
  globalCap: DEFAULT_BUILD_CAP,
  projectLimit: () => undefined,
};

/** The project a thread belongs to, or undefined (a pre-project thread). */
export type ProjectOf = (threadId: string) => string | undefined;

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
 * Pure: the items to start now. `active` lists the threads whose build runs hold a slot. An item
 * starts when the global cap and its project's limit both have a free slot (FR-Q2). `items` are in
 * enqueue order, so walking them starts the oldest eligible item first across projects and keeps
 * each project FIFO. `canStart` skips an item whose thread cannot start yet (its conversation is
 * still busy), without giving its place away. Off-queue items (W10.3) start whenever they can and
 * use no slot.
 */
export function itemsToStart(input: {
  readonly items: readonly BuildQueueItem[];
  readonly limits: BuildLimits;
  readonly active: Iterable<string>;
  readonly projectOf: ProjectOf;
  readonly canStart: (item: BuildQueueItem) => boolean;
}): BuildQueueItem[] {
  const { limits, projectOf } = input;
  const inUse = new Map<string | undefined, number>();
  let globalInUse = 0;
  for (const threadId of input.active) {
    const project = projectOf(threadId);
    inUse.set(project, (inUse.get(project) ?? 0) + 1);
    globalInUse += 1;
  }
  const projectFree = (project: string | undefined): boolean => {
    if (project === undefined) return true;
    const limit = Math.min(limits.projectLimit(project) ?? limits.globalCap, limits.globalCap);
    return (inUse.get(project) ?? 0) < limit;
  };
  const picked: BuildQueueItem[] = [];
  for (const item of input.items) {
    if (!input.canStart(item)) continue;
    if (item.offQueue === true) {
      picked.push(item);
      continue;
    }
    if (globalInUse >= limits.globalCap) continue;
    const project = projectOf(item.threadId);
    if (!projectFree(project)) continue;
    picked.push(item);
    inUse.set(project, (inUse.get(project) ?? 0) + 1);
    globalInUse += 1;
  }
  return picked;
}
