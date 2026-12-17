import type { Repo } from "@pi-canopy/shared/threads/thread-fields";
import { describeFailure, runGit } from "@/lib/git/run-git";

export type ResolveRepoResult =
  | { readonly kind: "ok"; readonly repo: Repo }
  | { readonly kind: "invalid"; readonly message: string };

export type ResolveRepo = (args: {
  readonly path: string;
  readonly baseBranch?: string | undefined;
}) => Promise<ResolveRepoResult>;

async function gitLine(cwd: string, args: readonly string[]): Promise<string | { error: string }> {
  const result = await runGit({ cwd, args });
  if (result.kind === "ok") return result.stdout.trim();
  return { error: describeFailure(args, result) };
}

/**
 * The repo a new tree starts from: `baseBranch` (default: the checked-out branch) and the commit it
 * points at now. The worktree itself is cp6c's.
 */
export const resolveRepo: ResolveRepo = async ({ path, baseBranch }) => {
  const branch = baseBranch ?? (await gitLine(path, ["symbolic-ref", "--short", "HEAD"]));
  if (typeof branch !== "string") {
    return { kind: "invalid", message: `${path} is not a git repo on a branch: ${branch.error}` };
  }
  const sha = await gitLine(path, ["rev-parse", "--verify", "--quiet", `${branch}^{commit}`]);
  if (typeof sha !== "string" || sha === "") {
    return { kind: "invalid", message: `${path} has no commit on branch ${branch}` };
  }
  return { kind: "ok", repo: { path, baseBranch: branch, baseSha: sha } };
};
