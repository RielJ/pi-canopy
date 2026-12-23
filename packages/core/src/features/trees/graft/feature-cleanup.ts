/**
 * Clean up after a graft (F71): removes the worktrees and deletes the branches the squash took.
 *
 * A branch goes only when all of this holds, so its work is in base:
 *
 * - the tree's `grafts` record says `merged`, names the branch, and base holds the squash commit;
 * - core made it, and its tip is still the sha that was squashed;
 * - its worktree is gone, or stands at that sha without changed or untracked files. Git itself
 *   refuses to remove a folder with such files, so one written meanwhile is safe too;
 * - no other worktree has it checked out.
 *
 * Every other branch of the tree stays, with its folder, and is listed. A node that works again
 * later gets a new branch of the same name, cut from the squash commit. Safe to repeat.
 */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { CleanupFeatureResult } from "@pi-canopy/shared/grow/grow";
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import type { Logger } from "pino";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import { runGit } from "@/lib/git/run-git";
import { liveThreads } from "../close/live-threads";
import type { ThreadRecords } from "../records/thread-records";
import type { WorktreeCleanup } from "../worktrees/cleanup";
import type { FolderShells } from "../worktrees/shelve-worktrees";
import { commitOf, registeredWorktrees, removeWorktree } from "../worktrees/worktree-git";
import type { WorktreeRecord, WorktreeRecords } from "../worktrees/worktree-records";
import { BRANCH_PREFIX } from "../worktrees/worktrees";
import type { Graft } from "./graft";
import { commitInBase } from "./graft-git";
import type { GraftRecords } from "./graft-records";

export type FeatureCleanupFailure =
  | { readonly kind: "not_found" | "conflict"; readonly message: string }
  | { readonly kind: "busy"; readonly message: string; readonly liveThreads: LiveThreadRef[] };

export type FeatureCleanup = (input: {
  readonly treeId: TreeId;
  readonly keep: boolean;
}) => Promise<CleanupFeatureResult | FeatureCleanupFailure>;

export function createFeatureCleanup({
  records,
  worktrees,
  grafts,
  registry,
  graft,
  cleanup,
  shells,
  log,
  now,
}: {
  records: Pick<ThreadRecords, "getTree" | "getThread" | "listThreads" | "updateThread" | "touch">;
  worktrees: Pick<WorktreeRecords, "list" | "markRemoved" | "setBase">;
  grafts: Pick<GraftRecords, "get" | "save">;
  registry: Pick<HarnessRegistry, "get">;
  graft: Pick<Graft, "between">;
  cleanup: Pick<WorktreeCleanup, "whileIdle">;
  shells?: Pick<FolderShells, "closeFolder"> | undefined;
  log: Logger;
  now: () => number;
}): FeatureCleanup {
  /** Removes the folder of a squashed branch. False: it holds something else, so it stays. */
  async function removeFolder(record: WorktreeRecord, sha: string): Promise<boolean> {
    const { threadId, kind, repoPath, path } = record;
    const listed = await registeredWorktrees(repoPath);
    if (typeof listed === "string") return false;
    if (listed.some((each) => each.path === path) && (await commitOf(path, "HEAD")) !== sha) {
      return false;
    }
    await shells?.closeFolder(path);
    const removed = await removeWorktree({ repoPath, path, force: false });
    if (removed.kind === "failed") {
      log.info({ threadId, path, reason: removed.message }, "worktree kept after a merge");
      return false;
    }
    worktrees.markRemoved({ threadId, kind, at: now() });
    if (records.getThread(threadId)?.worktreePath === path) {
      records.updateThread({ id: threadId, patch: { worktreePath: null } });
    }
    return true;
  }

  async function deleteBranch(repoPath: string, branch: string, sha: string): Promise<boolean> {
    const ref = `refs/heads/${branch}`;
    const listed = await registeredWorktrees(repoPath);
    if (typeof listed === "string" || listed.some((each) => each.branchRef === ref)) return false;
    // Git deletes it only while it is still at `sha`.
    const deleted = await runGit({ cwd: repoPath, args: ["update-ref", "-d", ref, sha] });
    return deleted.kind === "ok";
  }

  async function cleanUp(
    treeId: TreeId,
    keep: boolean,
  ): Promise<CleanupFeatureResult | FeatureCleanupFailure> {
    const tree = records.getTree(treeId);
    if (tree === undefined) return { kind: "not_found", message: `No tree ${treeId}.` };
    const graft = grafts.get(treeId);
    if (graft?.state !== "merged") {
      return { kind: "conflict", message: "This tree is not merged into its base branch yet." };
    }
    const { squash } = graft;
    const settle = (choice: "done" | "kept"): void => {
      grafts.save({ ...graft, cleanup: choice, updatedAt: now() });
      records.touch(treeId);
    };
    if (keep) {
      settle("kept");
      return { cleanup: "kept", removedWorktrees: [], deletedBranches: [], unmergedBranches: [] };
    }
    const live = await liveThreads({ tree, records, registry });
    if (live.length > 0) {
      return {
        kind: "busy",
        message: "A thread of this tree is still running. Wait for it or stop it, then clean up.",
        liveThreads: live,
      };
    }

    const { path: repoPath, baseBranch } = tree.repo;
    const isInBase =
      squash !== undefined && (await commitInBase({ repoPath, baseBranch, commit: squash.commit }));
    const squashed = new Map(isInBase ? Object.entries(squash.branches) : []);
    const all = worktrees.list({ treeId, all: true });
    const branches = new Set([
      ...all.flatMap(({ branch }) => (branch === null ? [] : [branch])),
      ...squashed.keys(),
    ]);
    const removedWorktrees: string[] = [];
    const deletedBranches: string[] = [];
    const unmergedBranches: string[] = [];
    for (const branch of branches) {
      const tip = await commitOf(repoPath, `refs/heads/${branch}`);
      if (tip === undefined) continue;
      const own = all.filter((record) => record.branch === branch);
      let isMerged =
        branch.startsWith(BRANCH_PREFIX) && branch !== baseBranch && squashed.get(branch) === tip;
      for (const record of own) {
        if (!isMerged || record.removedAt !== null) continue;
        isMerged = await removeFolder(record, tip);
        if (isMerged) removedWorktrees.push(record.path);
      }
      if (isMerged && squash !== undefined && (await deleteBranch(repoPath, branch, tip))) {
        for (const { threadId, kind } of own) {
          worktrees.setBase({ threadId, kind, baseSha: squash.commit });
        }
        deletedBranches.push(branch);
      } else {
        unmergedBranches.push(branch);
      }
    }
    settle("done");
    log.info({ treeId, removedWorktrees, deletedBranches, unmergedBranches }, "feature cleaned up");
    return { cleanup: "done", removedWorktrees, deletedBranches, unmergedBranches };
  }

  return ({ treeId, keep }) =>
    graft.between(treeId, () => {
      const threadIds = new Set<ThreadId>(
        worktrees.list({ treeId, all: true }).map(({ threadId }) => threadId),
      );
      // Sorted, so two callers never wait on each other's threads.
      return cleanup.whileIdle([...threadIds].toSorted(), () => cleanUp(treeId, keep));
    });
}
