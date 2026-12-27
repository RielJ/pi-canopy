/**
 * A feature root's review gate (pi-kit RS-1 to RS-5), as the HEAD's Changes header and its card show
 * it. It never blocks a graft; the web asks before one that was not approved.
 */
import type { FeatureView } from "@pi-canopy/shared/grow/grow";
import { featureMergeBlocker } from "@pi-canopy/shared/grow/feature-merge";
import type { Ts } from "@pi-canopy/shared/keys";
import type { ReviewView } from "@pi-canopy/shared/review/review";

/**
 * Pure. Undefined for a tree with nothing to graft: no feature, no live node, all merged, or every
 * node done on a branch without commits. An approval that was given still shows on such a branch.
 */
export function reviewView(
  feature: FeatureView | undefined,
  approvedAt: Ts | undefined,
): ReviewView | undefined {
  if (feature === undefined || feature.mergeState === "merged") return undefined;
  const { done, total } = feature.progress;
  if (total === 0) return undefined;
  if (featureMergeBlocker(feature.progress) !== undefined) {
    return { state: "not_ready", nodesDone: done, nodesTotal: total };
  }
  if (approvedAt !== undefined) return { state: "approved", approvedAt };
  return feature.isEmpty === true ? undefined : { state: "ready_for_review" };
}
