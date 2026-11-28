/**
 * Tree workflow U4b: {@link createTreeUpkeep} wired to the thread projection, the harness and git.
 * Live trees are the feature roots that are not archived and have a repo.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { mergeConflicts } from "@/features/build/history";
import { featureBaseOf } from "@/features/feature-roots/feature-base";
import { isFeatureRoot } from "@/features/feature-roots/is-feature-root";
import type { JournalStore } from "@/features/journal/journal-store";
import { ThreadDocs } from "@/features/threads/thread-docs";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { mergeBaseIntoTree } from "./base-drift";
import type { LandingLocks } from "./landing";
import { createTreeUpkeep, type LiveTree, type TreeUpkeep } from "./tree-upkeep";

/** The projection fields {@link liveTrees} reads. */
type TreeSource = {
  threads(): readonly { readonly id: string; readonly doc: ThreadDoc }[];
  thread(id: string): { readonly doc: ThreadDoc } | undefined;
};

export function liveTrees(projection: TreeSource): LiveTree[] {
  const trees: LiveTree[] = [];
  for (const thread of projection.threads()) {
    const doc = thread.doc;
    if (!isFeatureRoot(doc) || doc.archived || doc.repo === undefined) continue;
    trees.push({
      rootId: thread.id,
      target: { repoPath: doc.repo.path, branch: doc.featureBranch },
      base: featureBaseOf(doc, (id) => projection.thread(id)?.doc),
    });
  }
  return trees;
}

export function createTreeUpkeepService(input: {
  readonly harness: Pick<Harness, "commit">;
  readonly projection: Pick<ThreadProjection, "threads" | "thread">;
  readonly journal: () => Pick<JournalStore, "append"> | undefined;
  readonly locks: LandingLocks;
  /** U5 runs the Done nodes' `accept` commands; until then nothing reruns. */
  readonly queueReruns?: (rootId: string) => void;
  readonly log: (message: string) => void;
  readonly context: Context;
}): TreeUpkeep {
  const { harness, projection, context } = input;
  return createTreeUpkeep({
    trees: () => liveTrees(projection),
    mergeBase: (tree) =>
      mergeBaseIntoTree({ target: tree.target, base: tree.base, locks: input.locks }),
    conflicts: (check) => mergeConflicts({ ...check, context }),
    recordHealth: async (rootId, update) => {
      const root = projection.thread(rootId);
      if (root === undefined) return;
      await harness.commit(async (tx) => {
        const row = await tx.doc(ThreadDocs, rootId, root.doc);
        const next = update(row.treeHealth);
        if (JSON.stringify(next) === JSON.stringify(row.treeHealth)) return;
        if (next === undefined) delete row.treeHealth;
        else row.treeHealth = next;
      }, context);
    },
    journal: input.journal,
    queueReruns: input.queueReruns ?? (() => {}),
    log: input.log,
  });
}
