/**
 * The one test for "this thread is a feature root" (FR-I6). Launch writes `featureOf` and
 * `featureBranch` on the HEAD in one commit, so a feature root has both: the merge steps need the
 * branch, and the driver that gets each node's summary (FR-I9) is `featureOf`.
 */
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";

export type FeatureRootDoc = ThreadDoc & {
  readonly kind: "head";
  readonly featureOf: string;
  readonly featureBranch: string;
};

export function isFeatureRoot(doc: ThreadDoc): doc is FeatureRootDoc {
  return doc.kind === "head" && doc.featureOf !== undefined && doc.featureBranch !== undefined;
}

/**
 * Tree workflow U7: true when `threadId` is a live node below the HEAD of a feature tree. Its
 * proposals spawn nodes into that tree.
 */
export function isTreeNode(
  projection: { thread(id: string): { readonly doc: ThreadDoc } | undefined },
  threadId: string,
): boolean {
  const doc = projection.thread(threadId)?.doc;
  if (doc === undefined || doc.kind === "head" || doc.deletedAt !== undefined) return false;
  const root = projection.thread(doc.rootId)?.doc;
  return root !== undefined && isFeatureRoot(root);
}
