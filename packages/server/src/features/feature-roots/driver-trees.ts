/**
 * Multi-tree Grow FR-T2: a driver's trees are the live roots whose `featureOf` is the driver,
 * oldest first. `featureRootId` on the driver names only the first one.
 */
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";

type Row = { readonly id: string; readonly doc: ThreadDoc };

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
