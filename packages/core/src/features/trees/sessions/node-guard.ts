/** What a node's tool calls may touch, from the folder it works in and whose folder that is. */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Repo } from "@pi-canopy/shared/threads/thread-fields";
import type { SessionGuard } from "@/features/harness/port/harness";
import type { Worktrees } from "../worktrees/worktrees";

export function guardFor({
  worktrees,
  threadId,
  isHead,
  folder,
  repo,
}: {
  readonly worktrees: Pick<Worktrees, "recordOf">;
  readonly threadId: ThreadId;
  readonly isHead: boolean;
  /** Where the session works. */
  readonly folder: string;
  readonly repo: Pick<Repo, "baseBranch">;
}): SessionGuard {
  const own = worktrees.recordOf({ threadId, kind: isHead ? "build" : "edit" });
  // A node that asked for a worktree has one on record before it moves there.
  if (own !== undefined && own.path === folder && own.branch !== null) {
    return {
      folder,
      writes: true,
      git: { branch: own.branch, baseBranch: repo.baseBranch },
    };
  }
  // The head has the project folder; a child is a guest in the folder of a node above it.
  return { folder, writes: isHead };
}
