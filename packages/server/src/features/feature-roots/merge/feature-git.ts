/**
 * Git steps of a feature root (loop factory FR-M2 to FR-M5): integrate a Done node into the
 * feature branch, merge the feature branch into base, and clean up.
 *
 * Rules every step keeps:
 * - Nothing is pushed, and no branch is deleted with `-D`: only `git branch -d`, and only after
 *   `merge-base --is-ancestor` says the branch is in base.
 * - Every step is idempotent (FR-M5): an integrated node, a merged feature and a removed worktree
 *   or branch are reported, not redone.
 * - A git call that does not exit (the 120 s timeout in `runGit`, an abort) stops the step with
 *   {@link GIT_TIMED_OUT}. Cleanup reads everything it needs before it changes anything, so a
 *   timeout while reading changes nothing.
 * - A git that never starts (no binary, no permission, a missing `cwd`: Node's `spawn git ENOENT`)
 *   stops the step as `failed` with that message, not as a timeout.
 */
import { mkdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { describeFailure, runGit, type GitResult } from "@/features/build/git";
import { DEFAULT_MERGE_IDENTITY, type GitIdentity } from "@/features/build/worktrees";

export const GIT_TIMED_OUT = "git timed out; nothing changed";

/** Runs `git <args>` in `cwd`; tests replace it to simulate a timeout. */
export type Git = (
  cwd: string,
  args: readonly string[],
  env?: Readonly<Record<string, string>>,
) => Promise<GitResult>;

export function defaultGit(context: Context = BACKGROUND_CONTEXT): Git {
  return (cwd, args, env) => runGit({ cwd, args, context, ...(env === undefined ? {} : { env }) });
}

/**
 * A step stopped: `refused` names why (dirty files, another worktree; `files` when the reason is a
 * list of unmerged files), `failed` is git's error.
 */
export type StepFailure =
  | { readonly kind: "refused"; readonly message: string; readonly files?: readonly string[] }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "timeout"; readonly message: typeof GIT_TIMED_OUT };

export class StepStop extends Error {
  constructor(readonly failure: StepFailure) {
    super(failure.message);
  }
}

/** Node's message for a process that never started: `spawn <file> <CODE>` (ENOENT, EACCES, …). */
const SPAWN_ERROR = /^spawn\b/;

/** A git call with no exit code: a spawn error is `failed` with its message; else `timeout`. */
export function noExit(
  args: readonly string[],
  result: Extract<GitResult, { readonly kind: "failed" }>,
): StepStop {
  if (SPAWN_ERROR.test(result.message))
    return new StepStop({ kind: "failed", message: describeFailure(args, result) });
  return new StepStop({ kind: "timeout", message: GIT_TIMED_OUT });
}

/** A git call that must succeed; a non-zero exit is `failed`, no exit see {@link noExit}. */
export async function must(
  git: Git,
  cwd: string,
  args: readonly string[],
  env?: Record<string, string>,
) {
  const result = await git(cwd, args, env);
  if (result.kind === "ok") return result.stdout;
  if (result.kind === "failed") throw noExit(args, result);
  throw new StepStop({ kind: "failed", message: describeFailure(args, result) });
}

/** Whether a git question answered yes (exit 0) or no (any exit code); no exit see {@link noExit}. */
export async function ask(git: Git, cwd: string, args: readonly string[]): Promise<boolean> {
  const result = await git(cwd, args);
  if (result.kind === "failed") throw noExit(args, result);
  return result.kind === "ok";
}

export async function guarded<T>(step: () => Promise<T>): Promise<T | StepFailure> {
  try {
    return await step();
  } catch (error) {
    if (error instanceof StepStop) return error.failure;
    throw error;
  }
}

export function identityEnv(identity: GitIdentity): Record<string, string> {
  return {
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  };
}

/** `path` with its parent resolved through symlinks, as git records worktree paths. */
async function canonical(path: string): Promise<string> {
  try {
    return join(await realpath(dirname(path)), basename(path));
  } catch {
    return resolve(path);
  }
}

async function branchExists(git: Git, repoPath: string, branch: string): Promise<boolean> {
  return ask(git, repoPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
}

type Worktree = { readonly path: string; readonly branch: string | undefined };

/** Registered worktrees; the first is the main checkout. */
export async function worktrees(git: Git, repoPath: string): Promise<Worktree[]> {
  const out = await must(git, repoPath, ["worktree", "list", "--porcelain", "-z"]);
  const list: { path: string; branch: string | undefined }[] = [];
  for (const field of out.split("\0")) {
    if (field.startsWith("worktree ")) list.push({ path: field.slice(9), branch: undefined });
    else if (field.startsWith("branch refs/heads/") && list.length > 0)
      list[list.length - 1]!.branch = field.slice("branch refs/heads/".length);
  }
  return list;
}

export async function unmergedFiles(git: Git, cwd: string): Promise<string[]> {
  const out = await must(git, cwd, ["diff", "--name-only", "--diff-filter=U", "-z"]);
  return out.split("\0").filter((file) => file !== "");
}

export async function mergeInProgress(git: Git, cwd: string): Promise<boolean> {
  return ask(git, cwd, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]);
}

export async function head(git: Git, cwd: string): Promise<string> {
  return (await must(git, cwd, ["rev-parse", "HEAD"])).trim();
}

/** OQ1: `<dataDir>/worktrees/<rootId>/feat-<slug>-integration`, next to the node worktrees. */
export function integrationPath(input: {
  readonly dataDir: string;
  readonly rootId: string;
  readonly featureBranch: string;
}): string {
  const slug = input.featureBranch.replace(/^canopy\/feat-/, "").replace(/[^A-Za-z0-9._-]/g, "-");
  return join(resolve(input.dataDir), "worktrees", input.rootId, `feat-${slug}-integration`);
}

/** The feature branch is checked out at `path` (added when missing). */
async function ensureIntegrationWorktree(
  git: Git,
  input: { readonly repoPath: string; readonly featureBranch: string; readonly path: string },
): Promise<string> {
  await mkdir(dirname(input.path), { recursive: true });
  const path = await canonical(input.path);
  const listed = await worktrees(git, input.repoPath);
  const here = listed.find((worktree) => worktree.path === path);
  if (here !== undefined) {
    if (here.branch === input.featureBranch) return path;
    throw new StepStop({
      kind: "failed",
      message: `${path} is a worktree on ${here.branch ?? "a detached HEAD"}, not ${input.featureBranch}.`,
    });
  }
  await must(git, input.repoPath, ["worktree", "prune"]);
  await rm(path, { recursive: true, force: true });
  await must(git, input.repoPath, ["worktree", "add", "--quiet", path, input.featureBranch]);
  return path;
}

/** Whether the integration worktree is registered (it may hold an open merge to report). */
async function integrationOpen(
  git: Git,
  input: { readonly repoPath: string; readonly path: string },
): Promise<boolean> {
  const path = await canonical(input.path);
  return (await worktrees(git, input.repoPath)).some((worktree) => worktree.path === path);
}

export type IntegrateResult =
  | { readonly kind: "merged"; readonly sha: string }
  | { readonly kind: "already_merged" }
  /**
   * The integration worktree stays mid-merge (FR-M2); `files` are repo-relative. `fresh`: this
   * call's merge made the conflict; false when the merge was already open (a re-run, a restart).
   */
  | {
      readonly kind: "conflict";
      readonly path: string;
      readonly files: readonly string[];
      readonly fresh: boolean;
    };

/**
 * FR-M2: merge a Done node's branch `--no-ff` into the feature branch in the integration
 * worktree. A conflict leaves the worktree mid-merge. Calling again while that merge is open
 * reports the same conflict; once it is resolved and committed, the node reads as merged.
 */
export function integrateNode(input: {
  readonly repoPath: string;
  readonly featureBranch: string;
  readonly nodeBranch: string;
  /** From {@link integrationPath}. */
  readonly path: string;
  readonly identity?: GitIdentity;
  readonly git?: Git;
}): Promise<IntegrateResult | StepFailure> {
  const git = input.git ?? defaultGit();
  return guarded(async () => {
    // U4a: a node that landed at finish() is in the branch already. Ask before adding the
    // integration worktree: it checks the branch out, and a checked-out branch blocks landings.
    const landed = await ask(git, input.repoPath, [
      "merge-base",
      "--is-ancestor",
      `refs/heads/${input.nodeBranch}`,
      `refs/heads/${input.featureBranch}`,
    ]);
    if (landed && !(await integrationOpen(git, input))) return { kind: "already_merged" };
    const path = await ensureIntegrationWorktree(git, input);
    const merging = await mergeInProgress(git, path);
    if (merging) {
      const pending = (await must(git, path, ["rev-parse", "MERGE_HEAD"])).trim();
      const tip = (await must(git, path, ["rev-parse", `refs/heads/${input.nodeBranch}`])).trim();
      if (pending === tip)
        return { kind: "conflict", path, files: await unmergedFiles(git, path), fresh: false };
      throw new StepStop({
        kind: "refused",
        message: `The integration worktree ${path} has another merge open; resolve it first.`,
      });
    }
    if (await ask(git, path, ["merge-base", "--is-ancestor", input.nodeBranch, "HEAD"]))
      return { kind: "already_merged" };
    const args = [
      "merge",
      "--no-ff",
      "--no-edit",
      "-m",
      `Merge ${input.nodeBranch} into ${input.featureBranch}`,
      input.nodeBranch,
    ];
    const merge = await git(path, args, identityEnv(input.identity ?? DEFAULT_MERGE_IDENTITY));
    if (merge.kind === "ok") return { kind: "merged", sha: await head(git, path) };
    if (merge.kind === "failed") throw noExit(args, merge);
    const files = await unmergedFiles(git, path);
    if (files.length === 0)
      throw new StepStop({ kind: "failed", message: describeFailure(args, merge) });
    return { kind: "conflict", path, files, fresh: true };
  });
}

/**
 * "I resolved it" (§12.4 against the integration worktree): commit the open merge once no file
 * is unmerged. With no merge open, the node is merged already (or never conflicted).
 */
export function finishIntegration(input: {
  readonly path: string;
  readonly identity?: GitIdentity;
  readonly git?: Git;
}): Promise<{ readonly kind: "merged"; readonly sha: string } | StepFailure> {
  const git = input.git ?? defaultGit();
  return guarded(async () => {
    if (!(await mergeInProgress(git, input.path)))
      return { kind: "merged", sha: await head(git, input.path) };
    const files = await unmergedFiles(git, input.path);
    if (files.length > 0)
      throw new StepStop({
        kind: "refused",
        message: `Still unmerged in ${input.path}.`,
        files,
      });
    const env = identityEnv(input.identity ?? DEFAULT_MERGE_IDENTITY);
    await must(git, input.path, ["commit", "--no-edit", "--quiet"], env);
    return { kind: "merged", sha: await head(git, input.path) };
  });
}

export type MergeIntoBaseResult =
  | { readonly kind: "merged"; readonly sha: string }
  | { readonly kind: "already_merged" }
  | { readonly kind: "conflict"; readonly files: readonly string[] };

/**
 * Whether base contains the feature branch. `unknown` when either branch is missing (a cleaned-up
 * feature has no branch left to check).
 */
export function featureInBase(input: {
  readonly repoPath: string;
  readonly baseBranch: string;
  readonly featureBranch: string;
  readonly git?: Git;
}): Promise<{ readonly kind: "in_base" | "not_in_base" | "unknown" } | StepFailure> {
  const git = input.git ?? defaultGit();
  return guarded(async () => {
    const repoPath = await realpath(input.repoPath).catch(() => resolve(input.repoPath));
    for (const branch of [input.featureBranch, input.baseBranch])
      if (!(await branchExists(git, repoPath, branch))) return { kind: "unknown" } as const;
    const contained = await ask(git, repoPath, [
      "merge-base",
      "--is-ancestor",
      `refs/heads/${input.featureBranch}`,
      `refs/heads/${input.baseBranch}`,
    ]);
    return { kind: contained ? "in_base" : "not_in_base" } as const;
  });
}

/**
 * FR-M3: merge the feature branch into base. Where base is checked out decides where:
 * - the project path: there, only with an empty `git status --porcelain`;
 * - another worktree: refused, naming it;
 * - nowhere: a temporary worktree at `tempPath`, removed afterwards.
 * A conflict aborts the merge and leaves the checkout as it was.
 */
export function mergeIntoBase(input: {
  readonly repoPath: string;
  readonly baseBranch: string;
  readonly featureBranch: string;
  /** Used only when base is not checked out anywhere; must not exist. */
  readonly tempPath: string;
  readonly identity?: GitIdentity;
  readonly git?: Git;
}): Promise<MergeIntoBaseResult | StepFailure> {
  const git = input.git ?? defaultGit();
  return guarded(async () => {
    const repoPath = await realpath(input.repoPath).catch(() => resolve(input.repoPath));
    if (!(await branchExists(git, repoPath, input.featureBranch)))
      throw new StepStop({
        kind: "failed",
        message: `Branch "${input.featureBranch}" does not exist.`,
      });
    const base = `refs/heads/${input.baseBranch}`;
    if (await ask(git, repoPath, ["merge-base", "--is-ancestor", input.featureBranch, base]))
      return { kind: "already_merged" };

    const listed = await worktrees(git, repoPath);
    const holder = listed.find((worktree) => worktree.branch === input.baseBranch);
    let cwd: string;
    let temporary = false;
    if (holder === undefined) {
      cwd = await canonical(input.tempPath);
      await mkdir(dirname(cwd), { recursive: true });
      await must(git, repoPath, ["worktree", "add", "--quiet", cwd, input.baseBranch]);
      temporary = true;
    } else if (holder.path === repoPath) {
      cwd = repoPath;
      const status = await must(git, cwd, ["status", "--porcelain", "-z"]);
      const files = dirtyFiles(status);
      if (files.length > 0)
        throw new StepStop({
          kind: "refused",
          message: "Main checkout has uncommitted changes.",
          files,
        });
    } else {
      throw new StepStop({
        kind: "refused",
        message: `${input.baseBranch} is checked out in another worktree: ${holder.path}`,
      });
    }

    try {
      const args = [
        "merge",
        "--no-ff",
        "--no-edit",
        "-m",
        `Merge ${input.featureBranch} into ${input.baseBranch}`,
        input.featureBranch,
      ];
      const merge = await git(cwd, args, identityEnv(input.identity ?? DEFAULT_MERGE_IDENTITY));
      if (merge.kind === "ok") return { kind: "merged", sha: await head(git, cwd) };
      if (merge.kind === "failed") {
        await git(cwd, ["merge", "--abort"]);
        throw noExit(args, merge);
      }
      const files = await unmergedFiles(git, cwd);
      await git(cwd, ["merge", "--abort"]);
      if (files.length === 0)
        throw new StepStop({ kind: "failed", message: describeFailure(args, merge) });
      return { kind: "conflict", files };
    } finally {
      if (temporary) {
        await git(repoPath, ["worktree", "remove", "--force", cwd]);
        await git(repoPath, ["worktree", "prune"]);
      }
    }
  });
}

/** Paths from `git status --porcelain -z` (a rename's second path is its source; skipped). */
function dirtyFiles(status: string): string[] {
  const fields = status.split("\0");
  const files: string[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index] ?? "";
    if (field.length < 4) continue;
    files.push(field.slice(3));
    if (field[0] === "R" || field[0] === "C") index += 1;
  }
  return files;
}

export type CleanupResult = {
  readonly removedWorktrees: readonly string[];
  readonly deletedBranches: readonly string[];
  readonly unmergedBranches: readonly string[];
};

const OWNED_BRANCH = /^(pi-canopy|canopy)\//;

/**
 * FR-M4: remove every given worktree that is registered (nodes and integration), then delete
 * every given `canopy/*` or `pi-canopy/*` branch that is merged into base with `git branch -d`.
 * Unmerged branches are listed and kept; missing worktrees and branches are skipped (FR-M5).
 * Everything is read first, so a timeout while reading changes nothing.
 */
export function cleanupFeature(input: {
  readonly repoPath: string;
  readonly baseBranch: string;
  readonly worktreePaths: readonly string[];
  readonly branches: readonly string[];
  /** Where `git branch -d` runs when base is not checked out anywhere; must not exist. */
  readonly tempPath: string;
  readonly git?: Git;
}): Promise<CleanupResult | StepFailure> {
  const git = input.git ?? defaultGit();
  return guarded(async () => {
    const repoPath = await realpath(input.repoPath).catch(() => resolve(input.repoPath));
    // Read: registered worktrees to remove, and which branches are merged into base.
    const listed = await worktrees(git, repoPath);
    const wanted = new Set(await Promise.all(input.worktreePaths.map(canonical)));
    const removable = listed.filter((worktree) => wanted.has(worktree.path));
    const merged: string[] = [];
    const unmerged: string[] = [];
    for (const branch of new Set(input.branches)) {
      if (!OWNED_BRANCH.test(branch) || branch === input.baseBranch) continue;
      if (!(await branchExists(git, repoPath, branch))) continue;
      const contained = await ask(git, repoPath, [
        "merge-base",
        "--is-ancestor",
        `refs/heads/${branch}`,
        `refs/heads/${input.baseBranch}`,
      ]);
      (contained ? merged : unmerged).push(branch);
    }

    // Change: worktrees first (a checked-out branch cannot be deleted), then branches.
    const removedWorktrees: string[] = [];
    for (const worktree of removable) {
      await must(git, repoPath, ["worktree", "remove", "--force", worktree.path]);
      removedWorktrees.push(worktree.path);
    }
    await must(git, repoPath, ["worktree", "prune"]);
    const deletedBranches: string[] = [];
    if (merged.length > 0) {
      // `branch -d` checks against HEAD: run it where base is checked out.
      const after = await worktrees(git, repoPath);
      const holder = after.find((worktree) => worktree.branch === input.baseBranch);
      let cwd = holder?.path;
      if (cwd === undefined) {
        cwd = await canonical(input.tempPath);
        await mkdir(dirname(cwd), { recursive: true });
        await must(git, repoPath, [
          "worktree",
          "add",
          "--quiet",
          "--detach",
          cwd,
          input.baseBranch,
        ]);
      }
      try {
        for (const branch of merged) {
          const deleted = await git(cwd, ["branch", "-d", branch]);
          if (deleted.kind === "failed") throw noExit(["branch", "-d", branch], deleted);
          // Still checked out somewhere the caller did not name: kept.
          (deleted.kind === "ok" ? deletedBranches : unmerged).push(branch);
        }
      } finally {
        if (holder === undefined) {
          await git(repoPath, ["worktree", "remove", "--force", cwd]);
          await git(repoPath, ["worktree", "prune"]);
        }
      }
    }
    return { removedWorktrees, deletedBranches, unmergedBranches: unmerged };
  });
}
