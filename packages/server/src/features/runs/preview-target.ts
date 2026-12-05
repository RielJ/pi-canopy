/**
 * Where a thread's preview runs (`.pi/plans/preview-spec.md`):
 *
 * - An open node with its own worktree (a Build node's, or a Discuss node's edit worktree) runs
 *   in it, so the dev server's hot reload shows the agent's edits as they land.
 * - Anything else runs at the commit its read tools see: a head at its feature branch, a Done
 *   node at its merged state. The previews feature checks that commit out in a scratch worktree.
 *
 * A worktree counts only while it is still checked out on the node's branch: a chain step's
 * shared worktree moves on, and a removed one fails the check.
 */
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { runGit } from "@/features/build/git";
import type { CommitSha } from "./tools/git-tree";

export type PreviewTarget =
  | { readonly kind: "worktree"; readonly path: string }
  | {
      readonly kind: "commit";
      readonly repoPath: string;
      readonly rootId: string;
      readonly threadId: string;
      readonly commit: CommitSha;
    };

/** The node's own worktree while it is open and still on its branch; undefined otherwise. */
export async function liveWorktreeOf(
  doc: Pick<ThreadDoc, "lifecycle" | "deletedAt" | "build" | "discussEdit">,
): Promise<string | undefined> {
  if (doc.deletedAt !== undefined) return undefined;
  if (doc.lifecycle === "completed" || doc.lifecycle === "dropped") return undefined;
  for (const own of [doc.build, doc.discussEdit]) {
    if (own === undefined) continue;
    const head = await runGit({ cwd: own.worktree, args: ["symbolic-ref", "--quiet", "HEAD"] });
    if (head.kind === "ok" && head.stdout.trim() === `refs/heads/${own.branch}`) {
      return own.worktree;
    }
  }
  return undefined;
}
