/**
 * The git steps behind a worktree: add it (idempotent), remove it, and look for a person's edits.
 * Every call goes through `runGit` (argv, no shell, scrubbed environment, no hooks).
 */
import { lstat, mkdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { CANOPY_FOLDER } from "@pi-canopy/shared/work-folders/work-folders";
import { isSecretPath } from "@/features/files/secret-files";
import { describeFailure, runGit } from "@/lib/git/run-git";
import { ownArea } from "./work-folder-disk";
import { makeDeletable, repairWorkFolders } from "./work-folder-files";

export type GitStep<T = Record<never, never>> =
  ({ readonly kind: "ok" } & T) | { readonly kind: "failed"; readonly message: string };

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

export type Registered = { readonly path: string; readonly branchRef: string | undefined };

/** Every worktree git lists for `repoPath`, or a failure message. */
export async function registeredWorktrees(repoPath: string): Promise<Registered[] | string> {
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

async function isSameFile(a: string, b: string): Promise<boolean> {
  try {
    const [left, right] = await Promise.all([readFile(a), readFile(b)]);
    return left.equals(right);
  } catch {
    return false;
  }
}

/**
 * Ignored secret files (`.env`, keys) that would be lost with the folder: git deletes ignored files
 * without a word, even without `--force`. One the checkout has an identical copy of is not listed,
 * nor is one inside a folder that is ignored as a whole, such as `node_modules`. Of `.pi/canopy`,
 * only the node's temporary files are left out.
 */
export async function unsavedSecrets(input: {
  readonly repoPath: string;
  readonly path: string;
}): Promise<GitStep<{ readonly files: readonly string[] }>> {
  const { repoPath, path } = input;
  const ignored = ["ls-files", "-z", "--others", "--ignored", "--exclude-standard"];
  const hasScratch = (await ownArea({ checkout: path, area: "tmp" })) !== undefined;
  const files = new Set<string>();
  for (const args of [
    [...ignored, "--directory"],
    // `--directory` can name `.pi/` alone, with a secret file inside `.pi/canopy`.
    [...ignored, "--", CANOPY_FOLDER, ...(hasScratch ? [`:(exclude)${CANOPY_FOLDER}/tmp`] : [])],
  ]) {
    const listed = await runGit({ cwd: path, args });
    if (listed.kind !== "ok") return { kind: "failed", message: describeFailure(args, listed) };
    for (const file of listed.stdout.split("\0")) {
      if (file === "" || file.endsWith("/") || !isSecretPath(file)) continue;
      if (hasScratch && file.startsWith(`${CANOPY_FOLDER}/tmp/`)) continue;
      if (!(await isSameFile(join(path, file), join(repoPath, file)))) files.add(file);
    }
  }
  return { kind: "ok", files: [...files] };
}

/**
 * `git worktree remove --force`, then `git worktree prune`. A folder that is already gone only
 * gets the prune. The branch stays. `force: false`: git itself refuses a folder with changed or
 * untracked files. A folder with {@link unsavedSecrets} is never removed.
 */
export async function removeWorktree(input: {
  readonly repoPath: string;
  readonly path: string;
  readonly force?: boolean;
}): Promise<GitStep<{ readonly removed: boolean }>> {
  const { repoPath, path, force = true } = input;
  const present = await isDirectory(path);
  if (present) {
    const secrets = await unsavedSecrets({ repoPath, path });
    if (secrets.kind === "failed") return secrets;
    if (secrets.files.length > 0) {
      return {
        kind: "failed",
        message: `${path} has ignored files that are nowhere else (${secrets.files.join(", ")}); kept.`,
      };
    }
    await repairWorkFolders(path);
    const scratch = await ownArea({ checkout: path, area: "tmp" });
    // Git stops halfway at a folder it may not write to.
    if (scratch !== undefined) await makeDeletable(scratch);
    const args = ["worktree", "remove", ...(force ? ["--force"] : []), path];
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
  await repairWorkFolders(path);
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

/** Commits on `HEAD` made since `baseSha` that no local branch holds; `except` does not count. */
export async function commitsOnNoBranch(input: {
  readonly path: string;
  readonly baseSha: string;
  readonly except: string | null;
}): Promise<GitStep<{ count: number }>> {
  const { path, baseSha, except } = input;
  const exclude = except === null ? [] : [`--exclude=${except}`];
  const args = ["rev-list", "--count", "HEAD", "--not", baseSha, ...exclude, "--branches"];
  const counted = await runGit({ cwd: path, args });
  if (counted.kind !== "ok") return { kind: "failed", message: describeFailure(args, counted) };
  return { kind: "ok", count: Number.parseInt(counted.stdout.trim(), 10) || 0 };
}

/** When `file` changed. One that is gone changed the nearest folder that is still there. */
async function changedAt(file: string): Promise<number> {
  try {
    return (await lstat(file)).ctimeMs;
  } catch (error) {
    if (dirname(file) === file) throw error;
    return changedAt(dirname(file));
  }
}

/**
 * Files a person changed after `since` (CL-4): every tracked or untracked file outside ignored
 * paths whose change time is later, and every tracked file that went after it. Ignored folders such
 * as `node_modules` are not listed, so they are not scanned.
 */
export async function editedSince(input: {
  readonly path: string;
  readonly since: number;
}): Promise<GitStep<{ readonly files: readonly string[] }>> {
  await repairWorkFolders(input.path);
  const args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  const listed = await runGit({ cwd: input.path, args });
  if (listed.kind !== "ok") return { kind: "failed", message: describeFailure(args, listed) };
  const files: string[] = [];
  for (const file of new Set(listed.stdout.split("\0").filter((name) => name !== ""))) {
    if ((await changedAt(join(input.path, file))) > input.since) files.push(file);
  }
  return { kind: "ok", files };
}

const WIP_SUBJECT = "wip: tree closed";
const WIP_TRAILER = "Canopy-WIP: close";
const COMMIT_IDENTITY = {
  GIT_AUTHOR_NAME: "pi-canopy",
  GIT_AUTHOR_EMAIL: "pi-canopy@localhost",
  GIT_COMMITTER_NAME: "pi-canopy",
  GIT_COMMITTER_EMAIL: "pi-canopy@localhost",
} as const;

export type ShelveResult = GitStep<{
  /** The WIP commit, when the worktree had uncommitted work. */
  readonly wip: string | undefined;
}>;

/**
 * Close's git step for one worktree: keep its uncommitted work as a WIP commit on its branch, then
 * remove the folder. The branch stays. A clean worktree gets no commit and a folder that is
 * already gone is skipped, so it is safe to run again.
 *
 * `commitWip: false` is for a detached scratch worktree, which has no branch to commit on: a
 * dirty one is kept and the step fails with its files named.
 */
export async function shelveWorktree(input: {
  readonly repoPath: string;
  readonly path: string;
  readonly commitWip: boolean;
}): Promise<ShelveResult> {
  const { repoPath, path } = input;
  let wip: string | undefined;
  if (await isDirectory(path)) {
    const dirty = await uncommittedFiles(path);
    if (dirty.kind === "failed") return dirty;
    if (dirty.files.length > 0) {
      if (!input.commitWip) {
        return {
          kind: "failed",
          message: `${path} has uncommitted changes (${dirty.files.join(", ")}); kept.`,
        };
      }
      // A commit on a detached HEAD would be on no branch once the folder is gone.
      const onBranch = await runGit({ cwd: path, args: ["symbolic-ref", "--quiet", "HEAD"] });
      if (onBranch.kind !== "ok") {
        return { kind: "failed", message: `${path} has uncommitted changes and no branch; kept.` };
      }
      for (const args of [
        ["add", "--all"],
        ["commit", "--no-verify", "--quiet", "-m", WIP_SUBJECT, "-m", WIP_TRAILER],
      ]) {
        const ran = await runGit({ cwd: path, args, env: COMMIT_IDENTITY });
        if (ran.kind !== "ok") return { kind: "failed", message: describeFailure(args, ran) };
      }
      const head = await runGit({ cwd: path, args: ["rev-parse", "HEAD"] });
      if (head.kind !== "ok") {
        return { kind: "failed", message: describeFailure(["rev-parse", "HEAD"], head) };
      }
      wip = head.stdout.trim();
    }
  }
  const removed = await removeWorktree({ repoPath, path });
  if (removed.kind === "failed") return removed;
  return { kind: "ok", wip };
}
