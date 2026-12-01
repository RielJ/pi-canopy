/**
 * Which commit a thread's discuss tools (read, ls, grep, run) see. One rule for the resolver in
 * `feature.ts` and the prompt line in `canopy-context.ts`, so the model is told what it reads.
 *
 * - A build thread: its build branch at its latest commit (spec §12.4).
 * - A discuss thread under a build thread (FR-P1): the parent's build branch at its latest commit.
 *   It starts when the build is Done, which can be before the build is merged into the feature
 *   branch, so the feature branch may not have the parent's work yet. Once cleanup deletes the
 *   build branch, the resolver reads `fallback` (the rules below).
 * - A thread in a launched feature (its root is a feature root, FR-I6): the feature branch at its
 *   latest commit, so HEAD and sub-heads read and test the children's merged work.
 * - Anything else: the root's base branch at its latest commit, so a long-lived root (Improve, a
 *   project chat) reads what was merged after it was created. The resolver falls back to the base
 *   commit when the branch is gone, and for roots with no repo.
 */
import { isFeatureRoot } from "@/features/feature-roots/is-feature-root";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";

type TreeSource =
  | { readonly kind: "feature"; readonly branch: string }
  | { readonly kind: "base"; readonly branch: string | undefined };

export type DiscussSource =
  | { readonly kind: "build"; readonly branch: string }
  | { readonly kind: "parent_build"; readonly branch: string; readonly fallback: TreeSource }
  | TreeSource;

export function discussSource(input: {
  readonly thread: ThreadDoc;
  readonly root: ThreadDoc | undefined;
  /** The thread's parent, when it has one. */
  readonly parent?: ThreadDoc | undefined;
}): DiscussSource {
  const { thread, root, parent } = input;
  if (thread.build !== undefined) return { kind: "build", branch: thread.build.branch };
  const tree: TreeSource =
    root !== undefined && isFeatureRoot(root)
      ? { kind: "feature", branch: root.featureBranch }
      : { kind: "base", branch: root?.repo?.baseBranch };
  if (parent?.build !== undefined)
    return { kind: "parent_build", branch: parent.build.branch, fallback: tree };
  return tree;
}

/**
 * The branches the resolver tries, in order, and whether it then falls back to the root's base
 * commit. A build thread's own branch has no fallback.
 */
export function discussBranches(source: DiscussSource): {
  readonly branches: readonly string[];
  readonly baseCommitFallback: boolean;
} {
  if (source.kind === "build") return { branches: [source.branch], baseCommitFallback: false };
  const tree =
    source.kind === "parent_build" ? [source.branch, source.fallback.branch] : [source.branch];
  return {
    branches: tree.filter((branch) => branch !== undefined),
    baseCommitFallback: true,
  };
}
