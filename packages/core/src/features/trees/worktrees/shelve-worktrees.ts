/**
 * Puts worktrees away for Close and for a delete: uncommitted work becomes a WIP commit on the
 * node's branch, the folder goes, the branch stays. One that cannot be removed keeps its record,
 * so a later try or the startup sweep finds it.
 */
import type { WipCommit, WorktreeFailure } from "@pi-canopy/shared/tree/tree-requests";
import type { ThreadRecords } from "../records/thread-records";
import { shelveWorktree } from "./worktree-git";
import type { WorktreeRecord, WorktreeRecords } from "./worktree-records";

/** The owner's shells in worktrees (sessions spec SH-9). */
export type FolderShells = {
  isOpenIn(path: string): boolean;
  /** Ends them, so nothing they run writes to a folder while it is removed. */
  closeFolder(path: string): Promise<void>;
};

export type Shelved = {
  readonly wipCommits: readonly WipCommit[];
  readonly worktreeFailures: readonly WorktreeFailure[];
};

export async function shelveWorktrees(
  {
    records,
    worktrees,
    shells,
    now,
  }: {
    readonly records: Pick<ThreadRecords, "getThread" | "updateThread">;
    readonly worktrees: Pick<WorktreeRecords, "markRemoved">;
    readonly shells?: Pick<FolderShells, "closeFolder"> | undefined;
    readonly now: () => number;
  },
  list: readonly WorktreeRecord[],
): Promise<Shelved> {
  const wipCommits: WipCommit[] = [];
  const worktreeFailures: WorktreeFailure[] = [];
  for (const { threadId, kind, repoPath, path, branch } of list) {
    await shells?.closeFolder(path);
    const shelved = await shelveWorktree({ repoPath, path, commitWip: branch !== null });
    if (shelved.kind === "failed") {
      worktreeFailures.push({ threadId, message: shelved.message });
      continue;
    }
    worktrees.markRemoved({ threadId, kind, at: now() });
    if (records.getThread(threadId)?.worktreePath === path) {
      records.updateThread({ id: threadId, patch: { worktreePath: null } });
    }
    if (shelved.wip !== undefined && branch !== null) {
      wipCommits.push({ threadId, branch, sha: shelved.wip });
    }
  }
  return { wipCommits, worktreeFailures };
}
