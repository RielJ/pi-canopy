/**
 * Tree milestones for pi feature trees (option1-rewrite.md slice 39). A pi tree a driver launched
 * keeps the driver's id in its `pi.driver` doc, and the driver chat gets the same rows a thread
 * tree's driver gets: launched, done, merged, closed (`improve/driver/milestones.ts`).
 *
 * A pi tree has no `featureDone` field. It is done once Merge into base would accept it: every
 * child done and none needs you (`featureMergeBlocker`). Pi trees do not wait for other trees, so
 * `waiting`, `released`, `blocked` and `release_failed` never come from here.
 */
import { z } from "zod";
import type { DriverProgress } from "@pi-canopy/shared/api/views";
import { featureMergeBlocker } from "@pi-canopy/shared/feature-roots/feature-root";
import type { TreeMilestoneEvent } from "@pi-canopy/shared/threads/transcript-entries";
import { type DocKey, docKind } from "@/features/engine/ports/tree-store";
import type {
  MilestoneFeed,
  MilestoneRoot,
  MilestoneTree,
} from "@/features/improve/driver/milestones";
import type { TreeRows } from "../tree-rows";

export const PiDriverSchema = z.strictObject({
  /** The driver thread whose plan launched the tree. */
  driverId: z.string().min(1),
});
export type PiDriver = z.infer<typeof PiDriverSchema>;

/** One per tree a driver launched, keyed by its root id. */
export const PiDriverDocs = docKind("pi.driver", PiDriverSchema);

export function driverKey(rootId: string): DocKey {
  return { scope: rootId, key: "driver" };
}

/** What the feed reads per tree, by root id. */
export interface PiMilestoneReaders {
  readonly driver: (rootId: string) => PiDriver | undefined;
  readonly progress: (rootId: string) => DriverProgress;
  readonly merged: (rootId: string) => boolean;
  readonly closed: (rootId: string) => boolean;
}

/** The events a pi tree shows now, in the order they happen. */
export function piTreeEvents(
  rootId: string,
  readers: Omit<PiMilestoneReaders, "driver">,
): TreeMilestoneEvent[] {
  const events: TreeMilestoneEvent[] = ["launched"];
  const merged = readers.merged(rootId);
  if (merged || featureMergeBlocker(readers.progress(rootId)) === undefined) events.push("done");
  if (merged) events.push("merged");
  if (readers.closed(rootId)) events.push("closed");
  return events;
}

/** The HEAD of each tree, for trees a driver launched. */
function driven(
  rows: Pick<TreeRows, "trees" | "nodes">,
  driver: PiMilestoneReaders["driver"],
): string[] {
  const found: string[] = [];
  for (const tree of rows.trees()) {
    const head = rows.nodes(tree.id).find((node) => node.nodeNo === 1);
    if (head !== undefined && driver(head.id) !== undefined) found.push(head.id);
  }
  return found;
}

export function piMilestoneFeed({
  rows,
  readers,
  ready,
  subscribe,
}: {
  rows: () => Pick<TreeRows, "trees" | "nodes">;
  readers: PiMilestoneReaders;
  ready: () => Promise<void>;
  subscribe: (listener: () => void) => () => void;
}): MilestoneFeed {
  return {
    ready,
    subscribe,
    roots: (): MilestoneRoot[] =>
      driven(rows(), readers.driver).map((rootId) => ({
        id: rootId,
        events: piTreeEvents(rootId, readers),
      })),
  };
}

/** A pi tree's title and driver, for `milestoneWriter`'s `tree`. */
export function piMilestoneTree(
  rows: Pick<TreeRows, "node" | "tree">,
  driver: PiMilestoneReaders["driver"],
  rootId: string,
): MilestoneTree | undefined {
  const node = rows.node(rootId);
  const link = driver(rootId);
  if (node === undefined || link === undefined) return undefined;
  const title = rows.tree(node.treeId)?.title ?? node.title;
  return { title, driverId: link.driverId };
}
