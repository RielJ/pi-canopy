/**
 * Multi-tree Grow FR-T2: a driver's trees are the live roots whose `featureOf` is the driver,
 * oldest first. `featureRootId` on the driver names only the first one.
 */
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";

type Row = { readonly id: string; readonly doc: ThreadDoc };

/**
 * The HEAD of a tree a driver launched on the pi engine (option1-rewrite slice 39f). The driver is
 * a thread; its pi trees are not in the thread projection, so they come through this port.
 */
export type PiHeadRef = {
  readonly id: string;
  readonly title: string;
  /** Absent while the tree is open. */
  readonly ended?: "merged" | "closed";
};

/**
 * The pi side of a driver's trees: their HEADs, oldest first, and delivery of a driver's message
 * to one of them. The message starts the HEAD's turn when it is idle and steers it when it runs.
 */
export type PiDriverTrees = {
  headsOf(driverId: string): readonly PiHeadRef[];
  /** A pi HEAD that has a driver; undefined for any other id. */
  head(id: string): (PiHeadRef & { readonly driverId: string }) | undefined;
  deliver(input: {
    readonly headId: string;
    readonly requestId: string;
    readonly text: string;
  }): Promise<void>;
};

export function driverTreesOf<T extends Row>(
  projection: { threads(): Iterable<T> },
  driverId: string,
): T[] {
  const trees: T[] = [];
  for (const thread of projection.threads()) {
    const { doc } = thread;
    if (doc.kind === "head" && doc.featureOf === driverId && doc.deletedAt === undefined) {
      trees.push(thread);
    }
  }
  return trees.sort((a, b) => a.doc.createdAt - b.doc.createdAt || a.id.localeCompare(b.id));
}

export type Blockers =
  | { readonly kind: "merged" }
  | { readonly kind: "pending" }
  | { readonly kind: "blocked"; readonly gone: { rootId: string; title: string }[] };

/**
 * FR-W4, FR-W6: where a waiting tree's blockers stand. `blocked` when one is closed or deleted
 * without merging, `pending` while one is still open, `merged` once all merged.
 */
export function blockersOf(
  projection: { thread(id: string): Pick<Row, "doc"> | undefined },
  waitsOn: readonly string[],
): Blockers {
  const gone: { rootId: string; title: string }[] = [];
  let pending = false;
  for (const rootId of waitsOn) {
    const doc = projection.thread(rootId)?.doc;
    if (doc?.mergeState === "merged") continue;
    if (doc === undefined || doc.deletedAt !== undefined || doc.closed !== undefined) {
      gone.push({ rootId, title: doc?.title ?? rootId });
    } else {
      pending = true;
    }
  }
  if (gone.length > 0) return { kind: "blocked", gone };
  return pending ? { kind: "pending" } : { kind: "merged" };
}
