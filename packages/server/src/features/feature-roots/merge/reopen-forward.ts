/**
 * Tree workflow U5: a reopened node gets a worktree on its old branch, fast-forwarded to the tree
 * tip. Its landing made the old branch an ancestor of the tree branch, so the fast-forward picks
 * up every sibling landing since, with no merge commit and no model turn. When the branches
 * diverged (the node committed after landing), it does nothing; `tree_sync` merges instead.
 */
import { type Git, defaultGit } from "./feature-git";

export type ForwardResult = "forwarded" | "current" | "skipped";

export async function fastForwardToTree(input: {
  /** The node's worktree, checked out on its own branch. */
  readonly worktree: string;
  readonly treeBranch: string;
  readonly git?: Git;
}): Promise<ForwardResult> {
  const git = input.git ?? defaultGit();
  const head = await git(input.worktree, ["rev-parse", "HEAD"]);
  const tree = await git(input.worktree, ["rev-parse", "--verify", `${input.treeBranch}^{commit}`]);
  if (head.kind !== "ok" || tree.kind !== "ok") return "skipped";
  if (head.stdout.trim() === tree.stdout.trim()) return "current";
  const merged = await git(input.worktree, ["merge", "--ff-only", "--quiet", input.treeBranch]);
  return merged.kind === "ok" ? "forwarded" : "skipped";
}
