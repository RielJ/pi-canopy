/**
 * The one test for "this thread is a feature root" (FR-I6, tree-roles FR-R7): a HEAD-led root
 * with a feature branch. An Improve launch writes `featureOf` too; a promoted root has none.
 */
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { isHeadLed } from "@pi-canopy/shared/threads/thread-role";

export type FeatureRootDoc = ThreadDoc & {
  readonly kind: "head";
  readonly featureBranch: string;
};

export function isFeatureRoot(doc: ThreadDoc): doc is FeatureRootDoc {
  return doc.kind === "head" && doc.featureBranch !== undefined && isHeadLed(doc);
}

/**
 * A live non-root node of a feature root's tree: its plan's nodes are placed under it, and its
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
