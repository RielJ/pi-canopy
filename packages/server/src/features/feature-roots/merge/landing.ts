/**
 * Tree workflow U4a: a Build node lands on its parent branch at `finish()` (plan section 5,
 * "Integration at `finish()`"). Until nested area branches (U10) exist, the parent branch is the
 * tree's feature branch.
 *
 * 1. {@link mergeTip} merges the parent branch's tip into the node's worktree. A conflict leaves the
 *    worktree mid-merge for the node to resolve.
 * 2. The caller runs the gate on the merged tree.
 * 3. {@link landNode} takes the branch's lock. If the tip is still the one merged in step 1, the
 *    branch moves to the node's commit with `update-ref`. If another node landed meanwhile, the new
 *    tip is merged in and the gate reruns while the lock is held: a moved tip always means a regate.
 *    A conflict under the lock returns to step 1's handling and releases the lock.
 *
 * The merge commit is written by `git merge` in the node's own worktree, not with `commit-tree`:
 * the regate needs the merged tree checked out there anyway, and only the node works in it.
 *
 * Landing refuses (`checked_out`) when the parent branch is checked out in any worktree, such as
 * the user's main checkout or an old integration worktree: moving it with `update-ref` would leave
 * that checkout stale. The node then integrates the old way, after it is Done (FR-M2). The one
 * exception is a clean worktree the caller names in `inPlace` (an idle HEAD building on its
 * feature branch, tree-roles O2): there the branch moves with `merge --ff-only`.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { DEFAULT_MERGE_IDENTITY, type GitIdentity } from "@/features/build/worktrees";
import {
  ask,
  defaultGit,
  type Git,
  guarded,
  head,
  identityEnv,
  mergeInProgress,
  must,
  noExit,
  type StepFailure,
  StepStop,
  unmergedFiles,
  worktrees,
} from "./feature-git";
import { type LockfileInstall, resolveDependencyConflict } from "./dependency-merge";
import { describeFailure } from "@/features/build/git";
import { type CommitSha, isCommitSha } from "@/lib/git/commit-sha";

/** Where a node lands: the repo and its parent branch. */
export type LandingTarget = { readonly repoPath: string; readonly branch: string };

/**
 * The parent branch of a Build node in a feature tree (its root's `featureBranch`). Undefined for
 * a node with no build, a tree with no feature branch, and a node that builds on that branch
 * itself.
 */
export function landingTargetOf(
  thread: Pick<ThreadDoc, "build">,
  root: Pick<ThreadDoc, "featureBranch" | "repo"> | undefined,
): LandingTarget | undefined {
  const branch = root?.featureBranch;
  const repoPath = root?.repo?.path;
  if (thread.build === undefined || branch === undefined || repoPath === undefined)
    return undefined;
  if (thread.build.branch === branch) return undefined;
  return { repoPath, branch };
}

/** One lock per parent branch: landings into it run one at a time, other branches in parallel. */
export type LandingLocks = {
  hold<T>(target: LandingTarget, work: () => Promise<T>): Promise<T>;
};

export function createLandingLocks(): LandingLocks {
  const tails = new Map<string, Promise<unknown>>();
  return {
    async hold(target, work) {
      const key = `${target.repoPath}\0${target.branch}`;
      const before = tails.get(key) ?? Promise.resolve();
      let release = () => {};
      const mine = new Promise<void>((resolve) => {
        release = resolve;
      });
      const tail = before.then(() => mine);
      tails.set(key, tail);
      await before;
      try {
        return await work();
      } finally {
        release();
        if (tails.get(key) === tail) tails.delete(key);
      }
    },
  };
}

export type TipMerge =
  /** The worktree now contains `tip` (merged, or it already did). */
  | { readonly kind: "merged"; readonly tip: string }
  /**
   * The worktree is mid-merge; `files` are repo-relative. `reason`: why the server left a
   * dependency-only conflict to the node (U4b).
   */
  | {
      readonly kind: "conflict";
      readonly tip: string;
      readonly files: readonly string[];
      readonly reason?: string;
    };

async function tipOf(git: Git, target: LandingTarget): Promise<string> {
  return (
    await must(git, target.repoPath, ["rev-parse", `refs/heads/${target.branch}^{commit}`])
  ).trim();
}

/**
 * The tree branch's current commit; undefined when git cannot read it (the branch is gone). U5
 * reruns Done nodes' gates there.
 */
export async function branchTip(
  target: LandingTarget,
  git: Git = defaultGit(),
): Promise<CommitSha | undefined> {
  try {
    const tip = await tipOf(git, target);
    return isCommitSha(tip) ? tip : undefined;
  } catch {
    return undefined;
  }
}

/** Merge commit `tip` into the worktree, unless it already contains it. */
async function mergeInto(
  git: Git,
  input: {
    readonly worktree: string;
    readonly target: LandingTarget;
    readonly tip: string;
    readonly identity: GitIdentity;
    readonly install: LockfileInstall | undefined;
  },
): Promise<TipMerge> {
  const { worktree, target, tip } = input;
  // A merge the node resolved with no change left to commit is still open: conclude it first.
  if (await mergeInProgress(git, worktree)) {
    const files = await unmergedFiles(git, worktree);
    if (files.length > 0) return { kind: "conflict", tip, files };
    await must(
      git,
      worktree,
      ["commit", "--no-edit", "--no-verify", "--no-gpg-sign"],
      identityEnv(input.identity),
    );
  }
  if (await ask(git, worktree, ["merge-base", "--is-ancestor", tip, "HEAD"])) {
    return { kind: "merged", tip };
  }
  const args = [
    "merge",
    "--no-edit",
    "--no-verify",
    "--no-gpg-sign",
    "-m",
    `Merge ${target.branch} into this node`,
    tip,
  ];
  const merge = await git(worktree, args, identityEnv(input.identity));
  if (merge.kind === "ok") return { kind: "merged", tip };
  if (merge.kind === "failed") throw noExit(args, merge);
  const files = await unmergedFiles(git, worktree);
  if (files.length === 0)
    throw new StepStop({ kind: "failed", message: describeFailure(args, merge) });
  // U4b: a conflict in only package.json and pnpm-lock.yaml is settled with no model call.
  const settled = await resolveDependencyConflict({
    git,
    worktree,
    files,
    ...(input.install === undefined ? {} : { install: input.install }),
  });
  if (settled.kind === "unresolved") {
    return settled.reason === undefined
      ? { kind: "conflict", tip, files }
      : { kind: "conflict", tip, files, reason: settled.reason };
  }
  await must(
    git,
    worktree,
    ["commit", "--no-edit", "--no-verify", "--no-gpg-sign"],
    identityEnv(input.identity),
  );
  return { kind: "merged", tip };
}

/** Step 1: merge the parent branch's current tip into the node's worktree. */
export function mergeTip(input: {
  readonly worktree: string;
  readonly target: LandingTarget;
  readonly identity?: GitIdentity;
  readonly git?: Git;
  /** U4b: regenerates a lockfile after a dependency-only conflict. Default: pnpm. */
  readonly install?: LockfileInstall;
}): Promise<TipMerge | StepFailure> {
  const git = input.git ?? defaultGit();
  return guarded(async () =>
    mergeInto(git, {
      worktree: input.worktree,
      target: input.target,
      tip: await tipOf(git, input.target),
      identity: input.identity ?? DEFAULT_MERGE_IDENTITY,
      install: input.install,
    }),
  );
}

/** A conflict marker git writes at the start of a line. */
const CONFLICT_MARKER = /^(?:<{7}|>{7})(?: |$)/m;

/**
 * Before `finish` commits: if the worktree is mid-merge, stage each conflicted file the node
 * resolved (no conflict markers left, or deleted) and return the files still marked. Not
 * mid-merge: no files.
 */
export function stageResolved(input: {
  readonly worktree: string;
  readonly git?: Git;
}): Promise<{ readonly kind: "checked"; readonly unresolved: readonly string[] } | StepFailure> {
  const git = input.git ?? defaultGit();
  const { worktree } = input;
  return guarded(async () => {
    if (!(await mergeInProgress(git, worktree))) return { kind: "checked", unresolved: [] };
    const files = await unmergedFiles(git, worktree);
    const marked = await Promise.all(
      files.map(async (file) => {
        const text = await readFile(join(worktree, file), "utf8").catch(() => undefined);
        return text !== undefined && CONFLICT_MARKER.test(text);
      }),
    );
    const resolved = files.filter((_, index) => marked[index] !== true);
    if (resolved.length > 0) await must(git, worktree, ["add", "--all", "--", ...resolved]);
    return { kind: "checked", unresolved: files.filter((_, index) => marked[index] === true) };
  });
}

/** A regate's outcome: `ok` lets the landing go ahead; `record` goes back to the caller. */
export type Regate<R> = { readonly ok: boolean; readonly record: R };

export type LandResult<R> =
  /** The parent branch now points at `sha`. `regate` is set when the tip had moved. */
  | { readonly kind: "landed"; readonly sha: string; readonly regate?: R }
  | Extract<TipMerge, { readonly kind: "conflict" }>
  | { readonly kind: "regate_failed"; readonly record: R }
  /** The parent branch is checked out at `path`; nothing moved. */
  | { readonly kind: "checked_out"; readonly path: string };

/** Step 3: under the branch's lock, move the parent branch to the node's commit. */
export function landNode<R>(input: {
  readonly worktree: string;
  readonly target: LandingTarget;
  /** The tip {@link mergeTip} merged. */
  readonly mergedTip: string;
  readonly locks: LandingLocks;
  /** Reruns the gate on the worktree; called only when the tip moved. */
  readonly regate: () => Promise<Regate<R>>;
  readonly identity?: GitIdentity;
  readonly git?: Git;
  readonly install?: LockfileInstall;
  /**
   * Tree-roles O2: true for a worktree that holds the parent branch and may move with it, such
   * as an idle HEAD's feature worktree (FR-R6). A clean one lands with `merge --ff-only` there,
   * so its files follow the branch. Default: none, so any checkout refuses.
   */
  readonly inPlace?: (path: string) => boolean;
}): Promise<LandResult<R> | StepFailure> {
  const git = input.git ?? defaultGit();
  const { worktree, target } = input;
  return input.locks.hold(target, () =>
    guarded(async (): Promise<LandResult<R>> => {
      const checkedOut = (await worktrees(git, target.repoPath)).find(
        (each) => each.branch === target.branch,
      );
      const holder =
        checkedOut !== undefined &&
        input.inPlace?.(checkedOut.path) === true &&
        (await must(git, checkedOut.path, ["status", "--porcelain"])).trim() === ""
          ? checkedOut.path
          : undefined;
      if (checkedOut !== undefined && holder === undefined) {
        return { kind: "checked_out", path: checkedOut.path };
      }
      const tip = await tipOf(git, target);
      let regate: R | undefined;
      if (tip !== input.mergedTip) {
        const merged = await mergeInto(git, {
          worktree,
          target,
          tip,
          identity: input.identity ?? DEFAULT_MERGE_IDENTITY,
          install: input.install,
        });
        if (merged.kind === "conflict") return merged;
        const rerun = await input.regate();
        if (!rerun.ok) return { kind: "regate_failed", record: rerun.record };
        regate = rerun.record;
      }
      const sha = await head(git, worktree);
      if (!(await ask(git, worktree, ["merge-base", "--is-ancestor", tip, sha]))) {
        throw new StepStop({
          kind: "failed",
          message: `This node's commit ${sha} does not contain ${target.branch} at ${tip}.`,
        });
      }
      if (holder !== undefined) {
        await must(git, holder, ["merge", "--ff-only", "--quiet", sha]);
        return regate === undefined ? { kind: "landed", sha } : { kind: "landed", sha, regate };
      }
      await must(git, target.repoPath, [
        "update-ref",
        "-m",
        `canopy: land ${sha}`,
        `refs/heads/${target.branch}`,
        sha,
        tip,
      ]);
      return regate === undefined ? { kind: "landed", sha } : { kind: "landed", sha, regate };
    }),
  );
}
