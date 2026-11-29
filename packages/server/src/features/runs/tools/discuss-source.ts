/**
 * Which commit a thread's discuss tools (read, ls, grep, run) see. One rule for the resolver in
 * `feature.ts` and the prompt line in `canopy-context.ts`, so the model is told what it reads.
 *
 * - A build thread: its build branch at its latest commit (spec §12.4).
 * - A thread in a launched feature (its root is a feature root, FR-I6): the feature branch at its
 *   latest commit, so HEAD and sub-heads read and test the children's merged work.
 * - Anything else: the root's base branch at its latest commit, so a long-lived root (Improve, a
 *   project chat) reads what was merged after it was created. The resolver falls back to the base
 *   commit when the branch is gone, and for roots with no repo.
 */
import { isFeatureRoot } from "@/features/feature-roots/is-feature-root";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";

export type DiscussSource =
  | { readonly kind: "build"; readonly branch: string }
  | { readonly kind: "feature"; readonly branch: string }
  | { readonly kind: "base"; readonly branch: string | undefined };

export function discussSource(input: {
  readonly thread: ThreadDoc;
  readonly root: ThreadDoc | undefined;
}): DiscussSource {
  const { thread, root } = input;
  if (thread.build !== undefined) return { kind: "build", branch: thread.build.branch };
  if (root !== undefined && isFeatureRoot(root))
    return { kind: "feature", branch: root.featureBranch };
  return { kind: "base", branch: root?.repo?.baseBranch };
}
