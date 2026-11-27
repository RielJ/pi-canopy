import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";

/**
 * The branch a feature root merges into (FR-M3): `featureBase`, else (roots from before it) the
 * base of the driver's Improve root, which is what launch cut the feature branch from, else
 * `repo.baseBranch`. Launch sets `repo.baseBranch` to the feature branch so nodes fork from it,
 * and a feature never merges into itself: undefined when that is the only base left.
 */
export function featureBaseOf(
  doc: ThreadDoc,
  thread: (id: string) => ThreadDoc | undefined,
): string | undefined {
  const driver = doc.featureOf === undefined ? undefined : thread(doc.featureOf);
  const improve = driver === undefined ? undefined : thread(driver.rootId);
  const base = doc.featureBase ?? improve?.repo?.baseBranch ?? doc.repo?.baseBranch;
  return base === undefined || base === doc.featureBranch ? undefined : base;
}
