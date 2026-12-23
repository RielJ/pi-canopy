/**
 * Lands a done build child on the branch of the nearest ancestor that owns a worktree. Below a head
 * without one there is no such branch: only a graft may move the tree's base branch, so the child
 * keeps its work on its own.
 */
import { createKeyedLock } from "@/lib/keyed-lock";
import type { ReadFiles } from "../reads/read-files";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { type NodeFolders, ownWorktree } from "../sessions/node-folders";
import type { Snapshots } from "../snapshots/turn-snapshots";
import { commitsSince } from "../worktrees/worktree-git";
import type { Worktrees } from "../worktrees/worktrees";
import { commitWork, landBranch } from "./landing-git";

export type ChildLandResult =
  /** The child has no work of its own to land. */
  | { readonly kind: "nothing" }
  | { readonly kind: "landed" }
  /** The child is done and its work stays on its branch; `note` tells its parent why. */
  | { readonly kind: "kept"; readonly note: string }
  | { readonly kind: "conflict"; readonly files: readonly string[] }
  | { readonly kind: "failed"; readonly message: string };

export interface ChildLanding {
  /** Changes git only, no thread's lifecycle. Safe to run again after any result. */
  land(child: ThreadRecord): Promise<ChildLandResult>;
}

export function createChildLanding({
  records,
  worktrees,
  folders,
  reads,
  snapshots,
}: {
  records: Pick<ThreadRecords, "getTree">;
  worktrees: Pick<Worktrees, "ensure" | "touch">;
  folders: Pick<NodeFolders, "above">;
  reads: Pick<ReadFiles, "moved">;
  snapshots: Pick<Snapshots, "settled">;
}): ChildLanding {
  const lock = createKeyedLock();
  return {
    async land(child) {
      if (ownWorktree(child) !== "edit") return { kind: "nothing" };
      const tree = records.getTree(child.treeId);
      if (tree === undefined) return { kind: "failed", message: `No tree ${child.treeId}.` };
      // Landing commits and merges in the child's folder: the end of its last turn comes first.
      await snapshots.settled(child.id);
      const above = await folders.above(child);
      if (!above.ok) return { kind: "failed", message: above.error };
      const target = above.value;
      const own = await worktrees.ensure({
        threadId: child.id,
        kind: "edit",
        base: target?.branch ?? undefined,
      });
      if (own.kind === "failed") return own;
      const message = `canopy: ${child.title}`;

      if (target === undefined || target.branch === null) {
        const committed = await commitWork({ worktree: own.path, message });
        if (committed.kind !== "committed") return committed;
        const ahead = await commitsSince(own.path, own.record.baseSha);
        if (ahead.kind === "failed") return ahead;
        if (ahead.count === 0) return { kind: "nothing" };
        return {
          kind: "kept",
          note:
            `Its work is on branch \`${own.branch}\`. Canopy did not merge it: no node above it ` +
            "has a branch of its own.",
        };
      }

      const landed = await landBranch({
        worktree: own.path,
        target: { repoPath: tree.repo.path, branch: target.branch, ownerPath: target.path },
        message,
        lock,
        onMove: ({ branch, files }) =>
          reads.moved(
            branch === "child"
              ? { ownerId: child.id, files }
              : { ownerId: target.threadId, files, landedBy: child.id },
          ),
      });
      switch (landed.kind) {
        case "landed":
          // The files canopy just wrote there are not a person's edits.
          worktrees.touch(target.threadId);
          return { kind: "landed" };
        case "checked_out":
          return {
            kind: "kept",
            note:
              `Its work is on branch \`${own.branch}\` and is not on \`${target.branch}\` yet: ` +
              (landed.dirty
                ? `\`${landed.path}\` has uncommitted changes. Commit them, then run `
                : `that branch is checked out in \`${landed.path}\`. Commit what is there, then run `) +
              `\`git merge ${own.branch}\` in that folder.`,
          };
        case "conflict":
        case "failed":
          return landed;
        default: {
          const _exhaustive: never = landed;
          return _exhaustive;
        }
      }
    },
  };
}
