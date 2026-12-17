/**
 * The git steps behind a worktree: add it (idempotent), remove it, and look for a person's edits.
 * Every call goes through `runGit` (argv, no shell, scrubbed environment, no hooks).
 */
import { lstat, mkdir, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { describeFailure, runGit } from "@/lib/git/run-git";

export type GitStep<T = Record<never, never>> =
  | ({ readonly kind: "ok" } & T)
  | { readonly kind: "failed"; readonly message: string };

const COMMIT_SHA = /^[0-9a-f]{40,64}$/;

/** The commit `ref` points at, or `undefined` when it does not resolve to one. */
export async function commitOf(cwd: string, ref: string): Promise<string | undefined> {
  const result = await runGit({
    cwd,
    args: ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
  });
  if (result.kind !== "ok") return undefined;
  const sha = result.stdout.trim();
  return COMMIT_SHA.test(sha) ? sha : undefined;
}

/** `path` with its parent resolved through symlinks, the way git lists worktree paths. */
export async function canonicalPath(path: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  return join(await realpath(dirname(path)), basename(path));
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

type Registered = { readonly path: string; readonly branchRef: string | undefined };

async function registeredWorktrees(repoPath: string): Promise<Registered[] | string> {
  const args = ["worktree", "list", "--porcelain", "-z"];
  const listed = await runGit({ cwd: repoPath, args });
  if (listed.kind !== "ok") return describeFailure(args, listed);
  const entries: { path: string; branchRef: string | undefined }[] = [];
  for (const field of listed.stdout.split("\0")) {
    if (field.startsWith("worktree ")) {
      entries.push({ path: field.slice("worktree ".length), branchRef: undefined });
    } else if (field.startsWith("branch ")) {
      const last = entries.at(-1);
      if (last !== undefined) last.branchRef = field.slice("branch ".length);
    }
  }
  return entries;
}

/** Makes sure `branch` exists in `repoPath`, cut at `from` when it does not. */
async function ensureBranch(input: {
  readonly repoPath: string;
  readonly branch: string;
  readonly from: string;
}): Promise<GitStep> {
  const ref = `refs/heads/${input.branch}`;
  if ((await commitOf(input.repoPath, ref)) !== undefined) return { kind: "ok" };
  const format = await runGit({ cwd: input.repoPath, args: ["check-ref-format", ref] });
  if (format.kind !== "ok") {
    return { kind: "failed", message: `"${input.branch}" is not a valid branch name.` };
  }
  const args = ["branch", "--no-track", input.branch, input.from];
  const created = await runGit({ cwd: input.repoPath, args });
  if (created.kind === "ok" || (await commitOf(input.repoPath, ref)) !== undefined) {
    return { kind: "ok" };
  }
  return { kind: "failed", message: describeFailure(args, created) };
}

/**
 * Makes sure a registered worktree stands at `path`: on `branch`, or detached at `startPoint` when
 * `branch` is `null`. A second call finds it and changes nothing. A registration without its
 * folder, or a folder without a registration (a crash, a manual delete), is cleared and added
 * fresh.
 */
export async function addWorktree(input: {
  readonly repoPath: string;
  readonly path: string;
  readonly branch: string | null;
  /** A commit sha: where a new branch is cut, or where a detached worktree stands. */
  readonly startPoint: string;
}): Promise<GitStep<{ readonly created: boolean }>> {
  const { repoPath, path, branch, startPoint } = input;
  if (branch !== null) {
    const ensured = await ensureBranch({ repoPath, branch, from: startPoint });
    if (ensured.kind === "failed") return ensured;
  }
  const listed = await registeredWorktrees(repoPath);
  if (typeof listed === "string") return { kind: "failed", message: listed };
  const here = listed.find((worktree) => worktree.path === path);
  if (here !== undefined && (await isDirectory(path))) {
    const wanted = branch === null ? undefined : `refs/heads/${branch}`;
    if (here.branchRef === wanted) return { kind: "ok", created: false };
    return {
      kind: "failed",
      message: `${path} is a worktree on ${here.branchRef ?? "a detached HEAD"}, not ${wanted ?? "a detached HEAD"}.`,
    };
  }
  if (branch !== null) {
    const elsewhere = listed.find(
      (worktree) => worktree.branchRef === `refs/heads/${branch}` && worktree.path !== path,
    );
    if (elsewhere !== undefined && (await isDirectory(elsewhere.path))) {
      return { kind: "failed", message: `${branch} is checked out at ${elsewhere.path}.` };
    }
  }
  await runGit({ cwd: repoPath, args: ["worktree", "prune"] });
  await rm(path, { recursive: true, force: true });
  const args =
    branch === null
      ? ["worktree", "add", "--quiet", "--detach", path, startPoint]
      : ["worktree", "add", "--quiet", path, branch];
  const added = await runGit({ cwd: repoPath, args });
  if (added.kind !== "ok") return { kind: "failed", message: describeFailure(args, added) };
  return { kind: "ok", created: true };
}

/**
 * `git worktree remove --force`, then `git worktree prune`. A folder that is already gone only
 * gets the prune. The branch stays.
 */
export async function removeWorktree(input: {
  readonly repoPath: string;
  readonly path: string;
}): Promise<GitStep<{ readonly removed: boolean }>> {
  const { repoPath, path } = input;
  const present = await isDirectory(path);
  if (present) {
    const args = ["worktree", "remove", "--force", path];
    const removed = await runGit({ cwd: repoPath, args });
    if (removed.kind !== "ok") return { kind: "failed", message: describeFailure(args, removed) };
  }
  const prune = await runGit({ cwd: repoPath, args: ["worktree", "prune"] });
  if (prune.kind !== "ok") {
    return { kind: "failed", message: describeFailure(["worktree", "prune"], prune) };
  }
  return { kind: "ok", removed: present };
}

/** The files a worktree has uncommitted, untracked ones included (ignored ones are not). */
export async function uncommittedFiles(
  path: string,
): Promise<GitStep<{ readonly files: readonly string[] }>> {
  const args = ["status", "--porcelain", "--untracked-files=all"];
  const status = await runGit({ cwd: path, args });
  if (status.kind !== "ok") return { kind: "failed", message: describeFailure(args, status) };
  const files = status.stdout
    .split("\n")
    .filter((line) => line.length > 3)
    .map((line) => line.slice(3));
  return { kind: "ok", files };
}

/** Commits on `HEAD` that `sha` lacks. */
export async function commitsSince(path: string, sha: string): Promise<GitStep<{ count: number }>> {
  const args = ["rev-list", "--count", `${sha}..HEAD`];
  const counted = await runGit({ cwd: path, args });
  if (counted.kind !== "ok") return { kind: "failed", message: describeFailure(args, counted) };
  return { kind: "ok", count: Number.parseInt(counted.stdout.trim(), 10) || 0 };
}

/**
 * Files a person changed after `since` (CL-4): every tracked or untracked file outside ignored
 * paths whose change time is later, and every tracked file that is gone. Ignored folders such as
 * `node_modules` are not listed, so they are not scanned.
 */
export async function editedSince(input: {
  readonly path: string;
  readonly since: number;
}): Promise<GitStep<{ readonly files: readonly string[] }>> {
  const args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  const listed = await runGit({ cwd: input.path, args });
  if (listed.kind !== "ok") return { kind: "failed", message: describeFailure(args, listed) };
  const files: string[] = [];
  for (const file of new Set(listed.stdout.split("\0").filter((name) => name !== ""))) {
    try {
      const info = await lstat(join(input.path, file));
      if (info.ctimeMs > input.since) files.push(file);
    } catch {
      files.push(file);
    }
  }
  return { kind: "ok", files };
}
