/**
 * Build worktrees (FR-23 to FR-26, spec §6.6): create a build thread's worktree at its start
 * point, record what the run committed, and remove the worktree while keeping the branch.
 *
 * Every step checks what already exists first, so a crash between steps is safe on restart:
 *
 * 1. The branch: created at the start point only when it does not exist. An existing branch is
 *    never moved, and is taken as is.
 * 2. The worktree: added for the branch only when no registered worktree is at the path. A stale
 *    registration or a leftover directory from a crash is cleared first.
 * 3. Two marker files in the worktree's own git dir (`.git/worktrees/<name>/`), which git ignores
 *    and `git worktree remove` deletes: `pi-canopy-base` (the branch tip before any dependency
 *    merge) and `pi-canopy-start` (the finished start point). With `pi-canopy-start` present,
 *    `ensureWorktree` changes nothing and returns it. Merges run only after `pi-canopy-base` is
 *    written, so a conflict can always reset to it.
 *
 * Nothing here pushes, writes to the base branch or a dependency branch, or deletes a branch
 * (FR-26). The only ref written besides creating the build branch is the build branch itself:
 * dependency merges, and the reset to its base after a conflict.
 */
import { mkdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import writeFileAtomic from "write-file-atomic";
import { isCommitSha, type CommitSha } from "@/lib/git/commit-sha";
import { describeFailure, runGit, type GitResult } from "./git";
import { BRANCH_PREFIX } from "./naming";

/** Author and committer of the merge commits the server makes for multi-dependency start points. */
export type GitIdentity = { readonly name: string; readonly email: string };

export const DEFAULT_MERGE_IDENTITY: GitIdentity = {
  name: "pi-canopy",
  email: "pi-canopy@localhost",
};

const BASE_MARKER = "pi-canopy-base";
const START_MARKER = "pi-canopy-start";

export type EnsureWorktreeInput = {
  /** The root's checkout. */
  readonly repoPath: string;
  /** From `buildLocation`. */
  readonly path: string;
  /** From `buildLocation`; starts with `pi-canopy/`, or is `base` for a root building itself. */
  readonly branch: string;
  /**
   * The branch builds start from: the root's base branch (`main`), or a feature root's feature
   * branch (FR-M1). Pick it with {@link worktreeBase}.
   */
  readonly base: string;
  /**
   * When `base` does not exist yet, create it at this branch's tip first (a feature branch is cut
   * from the project's base). An existing `base` is never moved.
   */
  readonly baseFrom?: string;
  /**
   * Branch names of the thread's build dependencies, in `dependsOn` order. The caller passes only
   * blocking dependencies: it filters out dropped and deleted ones with `isBlockingDependency`
   * from the threads feature (FR-12) before calling.
   */
  readonly dependencies: readonly string[];
  readonly mergeIdentity?: GitIdentity;
  readonly context?: Context;
};

export type EnsureWorktreeResult =
  | {
      readonly kind: "ready";
      readonly path: string;
      readonly branch: string;
      /** The commit the build starts from (FR-24). Keep it for `recordBuildResult`. */
      readonly startSha: CommitSha;
      /** This call added the worktree; false when an earlier call already had. */
      readonly created: boolean;
    }
  | {
      /** A dependency merge conflicted (FR-24). The worktree is clean, on the branch, at `baseSha`. */
      readonly kind: "conflict";
      readonly path: string;
      readonly branch: string;
      readonly baseSha: CommitSha;
      /** The dependency branch whose merge conflicted. */
      readonly dependency: string;
      /** Dependencies merged before it; the reset to `baseSha` undid them. */
      readonly mergedBefore: readonly string[];
      /** Paths with conflicts, relative to the worktree root. */
      readonly files: readonly string[];
    }
  | { readonly kind: "failed"; readonly message: string };

/**
 * FR-M1: the branch a build node's worktree starts from. A feature root's nodes start from its
 * feature branch, cut from the repository's base branch when missing; every other root's nodes
 * start from the base branch. Spread the result into {@link EnsureWorktreeInput}.
 */
export function worktreeBase(root: {
  readonly baseBranch: string;
  readonly featureBranch?: string | undefined;
}): { readonly base: string; readonly baseFrom?: string } {
  if (root.featureBranch === undefined) return { base: root.baseBranch };
  return { base: root.featureBranch, baseFrom: root.baseBranch };
}

type Git = (
  cwd: string,
  args: readonly string[],
  env?: Record<string, string>,
) => Promise<GitResult>;

function gitIn(context: Context): Git {
  return (cwd, args, env) => runGit({ cwd, args, context, ...(env === undefined ? {} : { env }) });
}

/** The commit `ref` points at, or undefined when it does not resolve to a commit. */
async function commitOf(git: Git, cwd: string, ref: string): Promise<CommitSha | undefined> {
  const result = await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  if (result.kind !== "ok") return undefined;
  const sha = result.stdout.trim();
  return isCommitSha(sha) ? sha : undefined;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** `path` with its parent resolved through symlinks, as git records worktree paths. */
async function canonical(path: string): Promise<string> {
  try {
    return join(await realpath(dirname(path)), basename(path));
  } catch {
    return path;
  }
}

type RegisteredWorktree = { readonly path: string; readonly branchRef: string | undefined };

/** The repository's worktrees, from `git worktree list --porcelain -z`. */
async function registeredWorktrees(
  git: Git,
  repoPath: string,
): Promise<RegisteredWorktree[] | string> {
  const args = ["worktree", "list", "--porcelain", "-z"];
  const listed = await git(repoPath, args);
  if (listed.kind !== "ok") return describeFailure(args, listed);
  const entries: RegisteredWorktree[] = [];
  let current: { path: string; branchRef: string | undefined } | undefined;
  for (const field of listed.stdout.split("\0")) {
    if (field.startsWith("worktree ")) {
      if (current !== undefined) entries.push(current);
      current = { path: field.slice("worktree ".length), branchRef: undefined };
    } else if (field.startsWith("branch ") && current !== undefined) {
      current.branchRef = field.slice("branch ".length);
    }
  }
  if (current !== undefined) entries.push(current);
  return entries;
}

async function readMarker(gitDir: string, name: string): Promise<CommitSha | undefined> {
  try {
    const sha = (await readFile(join(gitDir, name), "utf8")).trim();
    return isCommitSha(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

async function writeMarker(gitDir: string, name: string, sha: CommitSha): Promise<void> {
  await writeFileAtomic(join(gitDir, name), `${sha}\n`);
}

function identityEnv(identity: GitIdentity): Record<string, string> {
  return {
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  };
}

/** Step 1: the build branch exists. Creates it at the FR-24 creation point if missing. */
async function ensureBranch(
  git: Git,
  input: EnsureWorktreeInput,
): Promise<{ kind: "ok" } | { kind: "failed"; message: string }> {
  const ref = `refs/heads/${input.branch}`;
  if ((await commitOf(git, input.repoPath, ref)) !== undefined) return { kind: "ok" };
  // One dependency: its branch tip. None or several: the base tip (merges follow in the worktree).
  const [only, ...rest] = input.dependencies;
  const from = only !== undefined && rest.length === 0 ? only : input.base;
  if (from === input.base && input.baseFrom !== undefined) {
    const base = await ensureBaseBranch(git, input.repoPath, input.base, input.baseFrom);
    if (base.kind === "failed") return base;
  }
  const fromSha = await commitOf(git, input.repoPath, `refs/heads/${from}`);
  if (fromSha === undefined)
    return { kind: "failed", message: `Branch "${from}" does not exist in ${input.repoPath}.` };
  const args = ["branch", "--no-track", input.branch, fromSha];
  const created = await git(input.repoPath, args);
  if (created.kind === "ok") return { kind: "ok" };
  // Lost a race with another create: the branch is there now, which is all this step needs.
  if ((await commitOf(git, input.repoPath, ref)) !== undefined) return { kind: "ok" };
  return { kind: "failed", message: describeFailure(args, created) };
}

/** `base` exists; created at `baseFrom`'s tip when missing (FR-M1 feature branch). Never moved. */
async function ensureBaseBranch(
  git: Git,
  repoPath: string,
  base: string,
  baseFrom: string,
): Promise<{ kind: "ok" } | { kind: "failed"; message: string }> {
  const ref = `refs/heads/${base}`;
  if ((await commitOf(git, repoPath, ref)) !== undefined) return { kind: "ok" };
  const fromSha = await commitOf(git, repoPath, `refs/heads/${baseFrom}`);
  if (fromSha === undefined)
    return { kind: "failed", message: `Branch "${baseFrom}" does not exist in ${repoPath}.` };
  const args = ["branch", "--no-track", base, fromSha];
  const created = await git(repoPath, args);
  if (created.kind === "ok" || (await commitOf(git, repoPath, ref)) !== undefined)
    return { kind: "ok" };
  return { kind: "failed", message: describeFailure(args, created) };
}

/** Step 2: a registered worktree at `path` has the build branch checked out. */
async function ensureCheckout(
  git: Git,
  input: EnsureWorktreeInput,
  path: string,
): Promise<{ kind: "ok"; created: boolean } | { kind: "failed"; message: string }> {
  const ref = `refs/heads/${input.branch}`;
  const listed = await registeredWorktrees(git, input.repoPath);
  if (typeof listed === "string") return { kind: "failed", message: listed };
  const here = listed.find((worktree) => worktree.path === path);
  if (here !== undefined && (await isDirectory(path))) {
    if (here.branchRef === ref) return { kind: "ok", created: false };
    return {
      kind: "failed",
      message: `${path} is a worktree on ${here.branchRef ?? "a detached HEAD"}, not ${ref}.`,
    };
  }
  const elsewhere = listed.find((worktree) => worktree.branchRef === ref && worktree.path !== path);
  if (elsewhere !== undefined && (await isDirectory(elsewhere.path)))
    return { kind: "failed", message: `${input.branch} is checked out at ${elsewhere.path}.` };
  // A registration without its directory, or a directory without a registration, is left over
  // from a crash or a manual delete: clear both, then add the worktree fresh.
  await git(input.repoPath, ["worktree", "prune"]);
  await rm(path, { recursive: true, force: true });
  const args = ["worktree", "add", "--quiet", path, input.branch];
  const added = await git(input.repoPath, args);
  if (added.kind !== "ok") return { kind: "failed", message: describeFailure(args, added) };
  return { kind: "ok", created: true };
}

/** Undo a failed merge and put the branch back on `baseSha` with a clean tree. */
async function resetToBase(
  git: Git,
  path: string,
  baseSha: CommitSha,
): Promise<string | undefined> {
  if ((await commitOf(git, path, "MERGE_HEAD")) !== undefined) {
    await git(path, ["merge", "--abort"]);
  }
  const args = ["reset", "--hard", "--quiet", baseSha];
  const reset = await git(path, args);
  return reset.kind === "ok" ? undefined : describeFailure(args, reset);
}

/** Paths with unmerged entries in the worktree's index. */
async function conflictedFiles(git: Git, path: string): Promise<string[]> {
  const listed = await git(path, ["diff", "--name-only", "--diff-filter=U", "-z"]);
  if (listed.kind !== "ok") return [];
  return listed.stdout.split("\0").filter((file) => file !== "");
}

/**
 * Make sure the build thread's worktree exists at its FR-24 start point, and return that point.
 * Safe to call again after a crash at any step, and after it already succeeded (then a no-op).
 */
export async function ensureWorktree(input: EnsureWorktreeInput): Promise<EnsureWorktreeResult> {
  const git = gitIn(input.context ?? BACKGROUND_CONTEXT);
  // Tree-roles FR-R6: a HEAD-led root builds on its feature branch itself, which is its base.
  if (!input.branch.startsWith(BRANCH_PREFIX) && input.branch !== input.base)
    return {
      kind: "failed",
      message: `Build branch "${input.branch}" must start with ${BRANCH_PREFIX}.`,
    };
  const format = await git(input.repoPath, ["check-ref-format", `refs/heads/${input.branch}`]);
  if (format.kind !== "ok")
    return { kind: "failed", message: `"${input.branch}" is not a valid branch name.` };

  const branch = await ensureBranch(git, input);
  if (branch.kind === "failed") return branch;

  await mkdir(dirname(input.path), { recursive: true });
  const path = await canonical(input.path);
  const checkout = await ensureCheckout(git, input, path);
  if (checkout.kind === "failed") return checkout;
  const ready = (startSha: CommitSha) =>
    ({ kind: "ready", path, branch: input.branch, startSha, created: checkout.created }) as const;

  const gitDirResult = await git(path, ["rev-parse", "--absolute-git-dir"]);
  if (gitDirResult.kind !== "ok")
    return {
      kind: "failed",
      message: describeFailure(["rev-parse", "--absolute-git-dir"], gitDirResult),
    };
  const gitDir = gitDirResult.stdout.trim();

  const finished = await readMarker(gitDir, START_MARKER);
  if (finished !== undefined) return ready(finished);

  let baseSha = await readMarker(gitDir, BASE_MARKER);
  if (baseSha === undefined) {
    // No merge has run yet (merges wait for this marker), so HEAD is still the creation point.
    baseSha = await commitOf(git, path, "HEAD");
    if (baseSha === undefined) return { kind: "failed", message: `${path} has no HEAD commit.` };
    await writeMarker(gitDir, BASE_MARKER, baseSha);
  }

  if (input.dependencies.length >= 2) {
    // A crash mid-merge leaves MERGE_HEAD behind; start that merge over.
    if ((await commitOf(git, path, "MERGE_HEAD")) !== undefined) {
      await git(path, ["merge", "--abort"]);
    }
    const merged: string[] = [];
    for (const dependency of input.dependencies) {
      const tip = await commitOf(git, path, `refs/heads/${dependency}`);
      if (tip === undefined)
        return { kind: "failed", message: `Dependency branch "${dependency}" does not exist.` };
      const contained = await git(path, ["merge-base", "--is-ancestor", tip, "HEAD"]);
      if (contained.kind === "ok") {
        merged.push(dependency);
        continue;
      }
      const args = [
        "merge",
        "--no-ff",
        "--no-edit",
        "-m",
        `Merge ${dependency} into ${input.branch}`,
        tip,
      ];
      const merge = await git(
        path,
        args,
        identityEnv(input.mergeIdentity ?? DEFAULT_MERGE_IDENTITY),
      );
      if (merge.kind !== "ok") {
        const files = await conflictedFiles(git, path);
        const resetFailure = await resetToBase(git, path, baseSha);
        if (resetFailure !== undefined) return { kind: "failed", message: resetFailure };
        if (files.length === 0) return { kind: "failed", message: describeFailure(args, merge) };
        return {
          kind: "conflict",
          path,
          branch: input.branch,
          baseSha,
          dependency,
          mergedBefore: merged,
          files,
        };
      }
      merged.push(dependency);
    }
  }

  const startSha = await commitOf(git, path, "HEAD");
  if (startSha === undefined) return { kind: "failed", message: `${path} has no HEAD commit.` };
  await writeMarker(gitDir, START_MARKER, startSha);
  return ready(startSha);
}

export type BuildCommit = { readonly sha: CommitSha; readonly subject: string };

export type BuildRecordResult =
  | {
      readonly kind: "ok";
      readonly headSha: CommitSha;
      /** Commits on the branch since `startSha`, oldest first. */
      readonly commits: readonly BuildCommit[];
    }
  | { readonly kind: "failed"; readonly message: string };

/** FR-25: the build branch's head and its commits since the start point, read at run end. */
export async function recordBuildResult(input: {
  readonly repoPath: string;
  readonly branch: string;
  readonly startSha: CommitSha;
  readonly context?: Context;
}): Promise<BuildRecordResult> {
  const git = gitIn(input.context ?? BACKGROUND_CONTEXT);
  const ref = `refs/heads/${input.branch}`;
  const headSha = await commitOf(git, input.repoPath, ref);
  if (headSha === undefined)
    return { kind: "failed", message: `Build branch "${input.branch}" does not exist.` };
  const args = [
    "log",
    "--reverse",
    "--no-show-signature",
    "-z",
    "--format=%H%x00%s",
    `${input.startSha}..${headSha}`,
  ];
  const logged = await git(input.repoPath, args);
  if (logged.kind !== "ok") return { kind: "failed", message: describeFailure(args, logged) };
  const fields = logged.stdout.split("\0");
  const commits: BuildCommit[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const sha = fields[index]?.trim() ?? "";
    if (isCommitSha(sha)) commits.push({ sha, subject: fields[index + 1] ?? "" });
  }
  return { kind: "ok", headSha, commits };
}

export type RemoveWorktreeResult =
  | { readonly kind: "ok"; readonly removed: true }
  | { readonly kind: "ok"; readonly removed: false; readonly dirty?: true }
  | { readonly kind: "failed"; readonly message: string };

/**
 * FR-26: `git worktree remove --force` for a registered worktree at `path`, then prune. The branch
 * stays. A path that is not a registered worktree of `repoPath` is left alone (`removed: false`),
 * so this never deletes a directory git does not own.
 *
 * `keepIfDirty` (a Done build's worktree): keep it, with `dirty: true`, while `git status` lists
 * any change or untracked file, so work the agent did not commit is never lost. Ignored files
 * (node_modules, build output) do not count.
 */
export async function removeWorktree(input: {
  readonly repoPath: string;
  readonly path: string;
  readonly keepIfDirty?: boolean;
  readonly context?: Context;
}): Promise<RemoveWorktreeResult> {
  const git = gitIn(input.context ?? BACKGROUND_CONTEXT);
  const path = await canonical(input.path);
  const listed = await registeredWorktrees(git, input.repoPath);
  if (typeof listed === "string") return { kind: "failed", message: listed };
  if (!listed.some((worktree) => worktree.path === path)) {
    await git(input.repoPath, ["worktree", "prune"]);
    return { kind: "ok", removed: false };
  }
  if (input.keepIfDirty === true) {
    const statusArgs = ["status", "--porcelain"];
    const status = await git(path, statusArgs);
    if (status.kind !== "ok")
      return { kind: "failed", message: describeFailure(statusArgs, status) };
    if (status.stdout.trim() !== "") return { kind: "ok", removed: false, dirty: true };
  }
  const args = ["worktree", "remove", "--force", path];
  const removed = await git(input.repoPath, args);
  if (removed.kind !== "ok") return { kind: "failed", message: describeFailure(args, removed) };
  await git(input.repoPath, ["worktree", "prune"]);
  return { kind: "ok", removed: true };
}
