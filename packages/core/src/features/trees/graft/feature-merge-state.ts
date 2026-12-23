/**
 * Where a tree's feature branch stands against its base branch, for the read model. A tree has one
 * once its HEAD has a branch of its own; a closed tree offers nothing.
 */
import type { FeatureView } from "@pi-canopy/shared/grow/grow";
import type { TreeRecord } from "../records/thread-records";
import { commitOf } from "../worktrees/worktree-git";
import { featureWorktree, type WorktreeRecords } from "../worktrees/worktree-records";
import type { GraftRecord, GraftRecords } from "./graft-records";

export type FeatureMerge = Pick<
  FeatureView,
  "branch" | "base" | "mergeState" | "conflictFiles" | "cleanup"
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

  return async (tree) => {
    if (tree.closed !== null) return undefined;
    const branch = featureWorktree(worktrees, tree.id)?.branch;
    if (branch === undefined) return undefined;
    const view = { branch, base: tree.repo.baseBranch };
    const graft = grafts.get(tree.id);
    if (graft?.state === "conflict") {
      return { ...view, mergeState: "conflict", conflictFiles: [...graft.conflictFiles] };
    }
    if (graft?.state === "merged" && (await isAllMerged(tree, branch, graft))) {
      return { ...view, mergeState: "merged", cleanup: graft.cleanup ?? "offered" };
    }
    return { ...view, mergeState: "none" };
  };
}
