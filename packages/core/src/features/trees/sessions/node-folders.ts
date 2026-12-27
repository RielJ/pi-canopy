/**
 * Where a node works, and the branch its work lands on:
 *
 * - a build node, and a lead below the head in build mode: its own `edit` worktree, cut from the
 *   branch of the nearest ancestor that has one, else from the tree's base branch;
 * - a head in build mode: its own `build` worktree;
 * - any other node: the folder of the nearest ancestor with a worktree, else the repo path.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Repo } from "@pi-canopy/shared/threads/thread-fields";
import { err, ok, type Result } from "@/features/harness/port/result";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { WorktreeKind } from "../worktrees/worktree-records";
import type { Worktrees } from "../worktrees/worktrees";

export type FolderAbove = {
  readonly threadId: ThreadId;
  readonly path: string;
  readonly branch: string | null;
};

/** The error of a failed result is what git said. */
export interface NodeFolders {
  /**
   * The worktree of the nearest ancestor that owns one, created when it is missing. A build node's
   * branch is cut from its branch and lands on it. Undefined below a head without a worktree.
   */
  above(thread: Pick<ThreadRecord, "parentId">): Promise<Result<FolderAbove | undefined, string>>;
  /** The folder the node works in, created when it owns one and it is missing. */
  folderOf(thread: ThreadRecord, repo: Repo): Promise<Result<string, string>>;
  /** The same folder without creating it: a finished node's can be gone. */
  recordedFolderOf(thread: ThreadRecord, repo: Repo): string;
}

/** The worktree a node owns; null when it works in an ancestor's folder or the repo. */
export function ownWorktree(
  thread: Pick<ThreadRecord, "parentId" | "role" | "mode">,
): WorktreeKind | null {
  if (thread.parentId === null) return thread.mode === "build" ? "build" : null;
  // A lead leads in either mode; its mode says whether it also writes.
  const does = thread.role === "lead" ? thread.mode : thread.role;
  return does === "build" ? "edit" : null;
}

/** The node whose worktree the node works in: itself or an ancestor. Undefined: the repo path. */
export function folderOwner(
  thread: ThreadRecord,
  records: Pick<ThreadRecords, "getThread">,
): ThreadRecord | undefined {
  let at: ThreadRecord | undefined = thread;
  while (at !== undefined && ownWorktree(at) === null) {
    at = at.parentId === null ? undefined : records.getThread(at.parentId);
  }
  return at;
}

export function createNodeFolders({
  records,
  worktrees,
}: {
  records: Pick<ThreadRecords, "getThread">;
  worktrees: Pick<Worktrees, "ensure" | "recordOf">;
}): NodeFolders {
  const parentOf = (thread: Pick<ThreadRecord, "parentId">): ThreadRecord | undefined =>
    thread.parentId === null ? undefined : records.getThread(thread.parentId);

  const above: NodeFolders["above"] = async (thread) => {
    for (let at = parentOf(thread); at !== undefined; at = parentOf(at)) {
      const kind = ownWorktree(at);
      if (kind === null) continue;
      const folder = await worktrees.ensure({ threadId: at.id, kind });
      if (folder.kind === "failed") return err(folder.message);
      return ok({ threadId: at.id, path: folder.path, branch: folder.branch });
    }
    return ok(undefined);
  };

  return {
    above,
    recordedFolderOf(thread, repo) {
      const owner = folderOwner(thread, records);
      const kind = owner === undefined ? null : ownWorktree(owner);
      if (owner === undefined || kind === null) return repo.path;
      const recorded = worktrees.recordOf({ threadId: owner.id, kind })?.path;
      return owner.worktreePath ?? recorded ?? repo.path;
    },
    async folderOf(thread, repo) {
      const kind = ownWorktree(thread);
      // A folder still on record is there: Close and cleanup clear the path when they remove one.
      if (kind !== null && thread.worktreePath !== null) return ok(thread.worktreePath);
      const found = await above(thread);
      if (!found.ok) return found;
      if (kind === null) return ok(found.value?.path ?? repo.path);
      const folder = await worktrees.ensure({
        threadId: thread.id,
        kind,
        base: found.value?.branch ?? undefined,
      });
      return folder.kind === "failed" ? err(folder.message) : ok(folder.path);
    },
  };
}
