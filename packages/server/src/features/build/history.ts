/**
 * Read-only git history for build threads (spec §12.4): the diff a build made, and the ancestry
 * check behind `Behind dep`. Both run in the repository, so they work for a thread whose worktree
 * was removed; the diff also reads a live worktree's uncommitted files when it is given one.
 */
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { type CommitSha, isCommitSha } from "@/lib/git/commit-sha";
import { describeFailure, runGit } from "./git";

export type BuildDiffResult =
  | {
      readonly kind: "ok";
      /** The branch head; null when the branch does not exist (then `patch` is empty). */
      readonly headSha: CommitSha | null;
      /**
       * `git diff <startSha> <headSha>`, plus the worktree's uncommitted and untracked files when
       * a live worktree on the branch was given.
       */
      readonly patch: string;
    }
  | { readonly kind: "failed"; readonly message: string };

/**
 * The unified diff of the build against its start point. A running build edits its worktree and
 * commits only when it finishes, so with `worktree` the diff covers the working tree (uncommitted
 * and untracked files, `.gitignore` respected) as long as that worktree is checked out on the
 * branch. Otherwise it is the committed work: the branch head against the start point.
 */
export async function buildDiff(input: {
  readonly repoPath: string;
  readonly branch: string;
  readonly startSha: CommitSha;
  /** The build's worktree; ignored when it is gone or on another branch. */
  readonly worktree?: string;
  readonly context?: Context;
}): Promise<BuildDiffResult> {
  const run = (args: readonly string[]) =>
    runGit({
      cwd: input.repoPath,
      args,
      ...(input.context === undefined ? {} : { context: input.context }),
    });
  const resolved = await run([
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/heads/${input.branch}^{commit}`,
  ]);
  const head = resolved.kind === "ok" ? resolved.stdout.trim() : "";
  if (!isCommitSha(head)) return { kind: "ok", headSha: null, patch: "" };
  if (input.worktree !== undefined) {
    const live = await worktreeDiff({ ...input, worktree: input.worktree });
    if (live?.kind === "failed") return live;
    if (live !== undefined) return { kind: "ok", headSha: head, patch: live.patch };
  }
  const args = [...DIFF, input.startSha, head];
  const diffed = await run(args);
  if (diffed.kind !== "ok") return { kind: "failed", message: describeFailure(args, diffed) };
  return { kind: "ok", headSha: head, patch: diffed.stdout };
}

/** No external diff or textconv program runs (they are configurable in the repository). */
const DIFF = ["diff", "--no-color", "--no-ext-diff", "--no-textconv"] as const;

/**
 * The worktree's files against `startSha`, or undefined when the worktree is gone or not on the
 * branch. Stages into a copy of the worktree's index (`GIT_INDEX_FILE`), so the build's own index
 * never changes and only edited files are hashed again.
 */
async function worktreeDiff(input: {
  readonly branch: string;
  readonly startSha: CommitSha;
  readonly worktree: string;
  readonly context?: Context;
}): Promise<
  | { readonly kind: "ok"; readonly patch: string }
  | { readonly kind: "failed"; readonly message: string }
  | undefined
> {
  const run = (args: readonly string[], env?: Readonly<Record<string, string>>) =>
    runGit({
      cwd: input.worktree,
      args,
      ...(env === undefined ? {} : { env }),
      ...(input.context === undefined ? {} : { context: input.context }),
    });
  // A missing directory fails here too (`cwd` does not exist).
  const on = await run(["symbolic-ref", "--quiet", "HEAD"]);
  if (on.kind !== "ok" || on.stdout.trim() !== `refs/heads/${input.branch}`) return undefined;
  const located = await run(["rev-parse", "--git-path", "index"]);
  if (located.kind !== "ok") return undefined;
  const indexPath = located.stdout.trim();
  const realIndex = isAbsolute(indexPath) ? indexPath : join(input.worktree, indexPath);

  const scratch = await mkdtemp(join(tmpdir(), "canopy-diff-"));
  try {
    const env = { GIT_INDEX_FILE: join(scratch, "index") };
    const copied = await copyFile(realIndex, env.GIT_INDEX_FILE).then(
      () => true,
      () => false,
    );
    if (!copied) {
      const read = await run(["read-tree", "HEAD"], env);
      if (read.kind !== "ok") return undefined;
    }
    const staged = await run(["add", "--all"], env);
    if (staged.kind !== "ok") return undefined;
    const args = [...DIFF, "--cached", input.startSha];
    const diffed = await run(args, env);
    if (diffed.kind !== "ok") return { kind: "failed", message: describeFailure(args, diffed) };
    return { kind: "ok", patch: diffed.stdout };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Whether `ancestor` is contained in `descendant` (`git merge-base --is-ancestor`). Undefined when
 * git cannot tell (an unknown commit, a git failure).
 */
export async function isAncestor(input: {
  readonly repoPath: string;
  readonly ancestor: CommitSha;
  readonly descendant: CommitSha;
  readonly context?: Context;
}): Promise<boolean | undefined> {
  const result = await runGit({
    cwd: input.repoPath,
    args: ["merge-base", "--is-ancestor", input.ancestor, input.descendant],
    ...(input.context === undefined ? {} : { context: input.context }),
  });
  if (result.kind === "ok") return true;
  if (result.kind === "exit" && result.exitCode === 1) return false;
  return undefined;
}

export type MergeCheck =
  | { readonly kind: "clean" }
  | { readonly kind: "conflicts"; readonly paths: readonly string[] }
  | { readonly kind: "failed"; readonly message: string };

/**
 * Whether merging `theirs` into `ours` would conflict, without touching a worktree or the index
 * (`git merge-tree --write-tree`, git 2.38+; it writes only loose objects). `paths` lists each
 * conflicting file once.
 */
export async function mergeConflicts(input: {
  readonly repoPath: string;
  readonly ours: string;
  readonly theirs: string;
  readonly context?: Context;
}): Promise<MergeCheck> {
  const args = [
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    `refs/heads/${input.ours}`,
    `refs/heads/${input.theirs}`,
  ];
  const result = await runGit({
    cwd: input.repoPath,
    args,
    ...(input.context === undefined ? {} : { context: input.context }),
  });
  if (result.kind === "ok") return { kind: "clean" };
  // A conflict exits 1 and prints the tree id, then the conflicting files. A bad ref also exits 1,
  // with nothing on stdout.
  const [tree, ...rest] = result.kind === "exit" ? result.stdout.split("\n") : [];
  if (result.kind === "exit" && result.exitCode === 1 && /^[0-9a-f]{40,64}$/.test(tree ?? "")) {
    const paths = rest.filter((line) => line.length > 0);
    return { kind: "conflicts", paths: [...new Set(paths)] };
  }
  return { kind: "failed", message: describeFailure(args, result) };
}
