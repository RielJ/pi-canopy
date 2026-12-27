/** What a node's tool calls may touch, from the folder it works in and whose folder that is. */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { Repo } from "@pi-canopy/shared/threads/thread-fields";
import { type SessionGuard, TALK_MAX_STEPS } from "@/features/harness/port/harness";
import type { BuildChoice } from "../records/thread-records";
import type { ThreadRole } from "../roles/roles";
import { projectScratch, treeShared } from "../worktrees/scratch-folder";
import type { Worktrees } from "../worktrees/worktrees";

function headRefusal(choice: BuildChoice | null): string {
  if (choice === null) {
    return "Call `propose_build` first: the user chooses where you change files";
  }
  return choice === "separate"
    ? "Other sessions build this; describe the change to the user instead"
    : "End your turn now: canopy moves you into your own worktree";
}

export function guardFor({
  role,
  ...node
}: Parameters<typeof folderGuard>[0] & { readonly role: ThreadRole }): SessionGuard {
  const guard = folderGuard(node);
  return role === "discuss" ? { ...guard, maxSteps: TALK_MAX_STEPS } : guard;
}

function folderGuard({
  worktrees,
  threadId,
  treeId,
  isHead,
  folder,
  repo,
  buildChoice,
}: {
  readonly worktrees: Pick<Worktrees, "recordOf">;
  readonly threadId: ThreadId;
  readonly treeId: TreeId;
  readonly isHead: boolean;
  /** Where the session works. */
  readonly folder: string;
  readonly repo: Pick<Repo, "baseBranch" | "path">;
  /** The tree's. */
  readonly buildChoice: BuildChoice | null;
}): SessionGuard {
  const shared = treeShared(repo.path, treeId);
  const own = worktrees.recordOf({ threadId, kind: isHead ? "build" : "edit" });
  // A node that asked for a worktree has one on record before it moves there.
  if (own !== undefined && own.path === folder && own.branch !== null) {
    return {
      folder,
      writes: true,
      git: { branch: own.branch, baseBranch: repo.baseBranch },
      scratch: { checkout: folder },
      shared,
    };
  }
  if (!isHead) {
    // A guest in the folder of a node above it.
    return { folder, writes: false, writeRefusal: "Call `start_editing` first", shared };
  }
  return buildChoice === "project_folder"
    ? { folder, writes: true, scratch: projectScratch(folder, threadId), shared }
    : { folder, writes: false, writeRefusal: headRefusal(buildChoice), shared };
}
