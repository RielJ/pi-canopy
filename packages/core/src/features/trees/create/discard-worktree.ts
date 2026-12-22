/**
 * Undoes the worktree of a head whose tree was never written: the folder, then its branch. What
 * cannot be removed safely stays. The worktree's row stays active; the startup sweep
 * (`worktrees/cleanup.ts`) settles it, and retries a folder that is still there.
 */
import { runGit } from "@/lib/git/run-git";
import { commitOf, registeredWorktrees, removeWorktree } from "../worktrees/worktree-git";

export async function discardWorktree({
  repoPath,
  path,
}: {
  readonly repoPath: string;
  readonly path: string;
}): Promise<void> {
  const listed = await registeredWorktrees(repoPath);
  if (typeof listed === "string") return;
  const branchRef = listed.find((each) => each.path === path)?.branchRef;
  const sha = await commitOf(path, "HEAD");
  const removed = await removeWorktree({ repoPath, path, force: false });
  if (removed.kind === "failed" || branchRef === undefined || sha === undefined) return;
  // Git deletes the branch only while it is still at `sha`.
  await runGit({ cwd: repoPath, args: ["update-ref", "-d", branchRef, sha] });
}
