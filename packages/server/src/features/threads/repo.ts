/**
 * FR-1 repo checks for `POST /roots`: the path is absolute and contains `.git`, the base branch
 * exists (default: the checked-out branch), and its short SHA. git runs through
 * `node:child_process.execFile` with an argv array and no shell, so nothing in the path or branch
 * name is interpreted.
 */
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Repo } from "@pi-canopy/shared/threads/thread-fields";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 10_000;
/** Node's default (1 MiB) failed a K8 review on an 8 MB diff; matches `build/git.ts`. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/** No prompts, and no optional lock files: these checks only read. */
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };

export type RepoCheck =
  | { readonly kind: "ok"; readonly repo: Repo }
  | { readonly kind: "invalid"; readonly message: string };

type GitResult = { readonly kind: "ok"; readonly stdout: string } | { readonly kind: "failed" };

/** Run read-only git in `cwd` (argv, no shell, no prompts); `failed` on any error. */
export async function git(cwd: string, args: readonly string[]): Promise<GitResult> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      env: GIT_ENV,
      encoding: "utf8",
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
    });
    return { kind: "ok", stdout: stdout.trim() };
  } catch {
    return { kind: "failed" };
  }
}

async function hasDotGit(path: string): Promise<boolean> {
  try {
    // A directory in a normal checkout, a file in a linked worktree or submodule.
    await stat(join(path, ".git"));
    return true;
  } catch {
    return false;
  }
}

/** The checked-out branch and HEAD's short SHA; each null when unreadable (detached, no commits). */
export async function readHead(
  path: string,
): Promise<{ readonly branch: string | null; readonly shortSha: string | null }> {
  const [branch, sha] = await Promise.all([
    git(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
    git(path, ["rev-parse", "--verify", "--quiet", "--short", "HEAD^{commit}"]),
  ]);
  return {
    branch: branch.kind === "ok" && branch.stdout !== "" ? branch.stdout : null,
    shortSha: sha.kind === "ok" && sha.stdout !== "" ? sha.stdout : null,
  };
}

/** Check `repoPath` and resolve the base branch and its short SHA (FR-1). */
export async function resolveRepo({
  repoPath,
  baseBranch,
}: {
  repoPath: string;
  baseBranch?: string | undefined;
}): Promise<RepoCheck> {
  if (!isAbsolute(repoPath)) return { kind: "invalid", message: "repoPath must be absolute" };
  const path = resolve(repoPath);
  if (!(await hasDotGit(path))) {
    return { kind: "invalid", message: `${path} has no .git` };
  }

  let branch = baseBranch;
  if (branch === undefined) {
    const current = await git(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (current.kind === "failed" || current.stdout === "") {
      return { kind: "invalid", message: "HEAD is detached or unreadable; pass baseBranch" };
    }
    branch = current.stdout;
  }

  // `refs/heads/` keeps a branch name that starts with "-" from being read as an option.
  const sha = await git(path, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--short",
    `refs/heads/${branch}^{commit}`,
  ]);
  if (sha.kind === "failed" || sha.stdout === "") {
    return { kind: "invalid", message: `base branch ${branch} not found or has no commits` };
  }
  return { kind: "ok", repo: { path, baseBranch: branch, baseSha: sha.stdout } };
}
