/**
 * Where a tree's feature branch stands against its base branch, for the read model. A tree has one
 * once its HEAD has a branch of its own; a closed tree offers nothing.
 */
import type { FeatureView } from "@pi-canopy/shared/grow/grow";
import type { TreeRecord } from "../records/thread-records";
import { commitOf } from "../worktrees/worktree-git";
import { featureWorktree, type WorktreeRecords } from "../worktrees/worktree-records";
import { commitInBase } from "./graft-git";
import type { GraftRecord, GraftRecords } from "./graft-records";

export type FeatureMerge = Pick<
  FeatureView,
  "branch" | "base" | "mergeState" | "isEmpty" | "conflictFiles" | "cleanup"
>;

export type ReadFeatureMerge = (tree: TreeRecord) => Promise<FeatureMerge | undefined>;

export function createReadFeatureMerge({
  worktrees,
  grafts,
}: {
  worktrees: Pick<WorktreeRecords, "list">;
  grafts: Pick<GraftRecords, "get">;
}): ReadFeatureMerge {
  /** Whether the branch still stands where the last graft took it. */
  async function isAllMerged(tree: TreeRecord, branch: string, graft: GraftRecord) {
    if (graft.squash === undefined) return true;
    const tip = await commitOf(tree.repo.path, `refs/heads/${branch}`);
    // No branch: Clean up deleted it. At the squash commit: cut again after that, still unused.
    return (
      tip === undefined || tip === graft.squash.branches[branch] || tip === graft.squash.commit
    );
  }

  /**
   * Whether the branch has no commits of its own. That base contains the tip is not enough: it also
   * does after a merge by hand. So the tip must be the commit the branch was cut from.
   */
  async function isUnused(tree: TreeRecord, branch: string, cutFrom: string): Promise<boolean> {
    const { path: repoPath, baseBranch } = tree.repo;
    if ((await commitOf(repoPath, `refs/heads/${branch}`)) !== cutFrom) return false;
    return commitInBase({ repoPath, baseBranch, commit: cutFrom });
  }

  return async (tree) => {
    if (tree.closed !== null) return undefined;
    const worktree = featureWorktree(worktrees, tree.id);
    if (worktree === undefined) return undefined;
    const { branch, baseSha } = worktree;
    const view = { branch, base: tree.repo.baseBranch };
    const graft = grafts.get(tree.id);
    if (graft?.state === "conflict") {
      return { ...view, mergeState: "conflict", conflictFiles: [...graft.conflictFiles] };
    }
    if (graft?.state === "merged" && (await isAllMerged(tree, branch, graft))) {
      return { ...view, mergeState: "merged", cleanup: graft.cleanup ?? "offered" };
    }
    const isEmpty = await isUnused(tree, branch, baseSha);
    return { ...view, mergeState: "none", ...(isEmpty ? { isEmpty } : {}) };
  };
}
