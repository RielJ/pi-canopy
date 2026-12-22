/** Git reads of a project's repo: the checks before Add, its current state, its branches. */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { ListBranchesResponse } from "@pi-canopy/shared/projects/project-requests";
import { runGit } from "@/lib/git/run-git";

async function gitLine(cwd: string, args: readonly string[]): Promise<string | null> {
  const result = await runGit({ cwd, args });
  const line = result.kind === "ok" ? result.stdout.trim() : "";
  return line === "" ? null : line;
}

/** Whether `path` is a folder with a `.git`. */
export function isGitRepo(path: string): Promise<boolean> {
  return stat(join(path, ".git")).then(
    () => true,
    () => false,
  );
}

const checkedOutBranch = (path: string): Promise<string | null> =>
  gitLine(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);

export type BaseBranchResult =
  | { readonly kind: "ok"; readonly baseBranch: string }
  | { readonly kind: "invalid"; readonly message: string };

/**
 * The base branch of the repo at `path`: `wanted` when it exists, else the checked-out branch. The
 * checked-out branch may have no commit yet, as after `git init`.
 */
export async function resolveBaseBranch({
  path,
  wanted,
}: {
  path: string;
  wanted?: string | undefined;
}): Promise<BaseBranchResult> {
  if (!(await isGitRepo(path))) return { kind: "invalid", message: `${path} is not a git repo` };
  const current = await checkedOutBranch(path);
  if (wanted === undefined || wanted === current) {
    return current === null
      ? { kind: "invalid", message: `${path} has no checked-out branch; pass baseBranch` }
      : { kind: "ok", baseBranch: current };
  }
  // `refs/heads/` keeps a name that starts with "-" from being read as an option.
  const ref = `refs/heads/${wanted}^{commit}`;
  const sha = await gitLine(path, ["rev-parse", "--verify", "--quiet", ref]);
  return sha === null
    ? { kind: "invalid", message: `${path} has no branch ${wanted}` }
    : { kind: "ok", baseBranch: wanted };
}

export type RepoState = {
  readonly branch: string | null;
  readonly shortSha: string | null;
  readonly pathMissing: boolean;
};

export async function readRepoState(path: string): Promise<RepoState> {
  if (!(await isGitRepo(path))) return { branch: null, shortSha: null, pathMissing: true };
  const [branch, shortSha] = await Promise.all([
    checkedOutBranch(path),
    gitLine(path, ["rev-parse", "--verify", "--quiet", "--short", "HEAD^{commit}"]),
  ]);
  return { branch, shortSha, pathMissing: false };
}

/** Local branches, most recent commit first. A missing repo lists nothing. */
export async function listBranches(path: string): Promise<ListBranchesResponse> {
  const [refs, current] = await Promise.all([
    runGit({
      cwd: path,
      args: ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads"],
    }),
    checkedOutBranch(path),
  ]);
  if (refs.kind !== "ok") return { branches: [], current: null };
  return { branches: refs.stdout.split("\n").filter((line) => line !== ""), current };
}
