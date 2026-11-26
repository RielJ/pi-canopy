/**
 * Read-only git history for build threads (spec §12.4): the diff a build made, and the ancestry
 * check behind `Behind dep`. Both run in the repository, never in a worktree, so they work for a
 * thread whose worktree was removed.
 */
import type { Context } from "@earendil-works/chord/context";
import { type CommitSha, isCommitSha } from "@/lib/git/commit-sha";
import { describeFailure, runGit } from "./git";

export type BuildDiffResult =
  | {
      readonly kind: "ok";
      /** The branch head; null when the branch does not exist (then `patch` is empty). */
      readonly headSha: CommitSha | null;
      /** `git diff <startSha> <headSha>`: committed work only. */
      readonly patch: string;
    }
  | { readonly kind: "failed"; readonly message: string };

/** The unified diff of the build branch head against the start point. */
export async function buildDiff(input: {
  readonly repoPath: string;
  readonly branch: string;
  readonly startSha: CommitSha;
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
  // No external diff or textconv program runs (they are configurable in the repository).
  const args = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", input.startSha, head];
  const diffed = await run(args);
  if (diffed.kind !== "ok") return { kind: "failed", message: describeFailure(args, diffed) };
  return { kind: "ok", headSha: head, patch: diffed.stdout };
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
