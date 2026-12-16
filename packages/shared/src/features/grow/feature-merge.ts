import type { DriverProgress } from "./grow";

/**
 * Merge into base waits until every node of the feature (HEAD excluded) is completed and none
 * needs you. Dropped nodes land nothing and do not count; a feature with only dropped nodes is
 * refused. Returns why it waits, or undefined when the feature can merge. The chat's Merge into
 * base button reads it.
 */
export function featureMergeBlocker(progress: DriverProgress): string | undefined {
  const { done, total, needsYou, dropped = 0 } = progress;
  if (total === 0)
    return dropped > 0
      ? "Every node was dropped, so the feature has nothing to merge."
      : "The feature has no nodes yet.";
  if (needsYou > 0) return `${nodeCount(needsYou)} ${needsYou === 1 ? "needs" : "need"} you.`;
  if (done < total) return `${done} of ${nodeCount(total)} completed.`;
  return undefined;
}

function nodeCount(count: number): string {
  return `${count} ${count === 1 ? "node" : "nodes"}`;
}
