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
