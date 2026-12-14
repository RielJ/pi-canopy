/**
 * Tree workflow U8, merging a tree into base (plan section 6 and "Branch cleanup").
 *
 * The tree lands on base as one squashed commit whose message is the head's tree-done summary.
 * `git merge-tree --write-tree` builds the merged tree from objects only, so a conflict changes
 * nothing. A clean result becomes one `commit-tree` with base as its only parent. Base then moves:
 * - not checked out anywhere: `update-ref <new> <old>`, which refuses if base moved meanwhile;
 * - checked out in the project path with a clean status: `merge --ff-only`, which also updates
 *   the files there;
 * - checked out in another worktree: refused, naming it.
 *
 * Before squashing, every tree branch that the tree tip contains is recorded with its sha. After a
 * squash, `git branch -d` refuses those branches (base has no ancestry link to them), so cleanup
 * deletes each with `update-ref -d <ref> <recorded sha>`, which keeps a branch that moved since.
 */
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { DEFAULT_MERGE_IDENTITY, type GitIdentity } from "@/features/build/worktrees";
import {
  ask,
  defaultGit,
  guarded,
  identityEnv,
  must,
  noExit,
  StepStop,
  worktrees,
  type Git,
  type StepFailure,
} from "./feature-git";

export type SquashResult =
  /** Base already holds everything on the tree branch; nothing changed. */
  | { readonly kind: "already_merged" }
  | {
      readonly kind: "squashed";
      /** The squash commit, now base's tip. */
      readonly commit: string;
      /** The tree branch's tip that was squashed. */
      readonly tip: string;
      /** Each tree branch the tip contained, with its sha when recorded. */
      readonly branches: Readonly<Record<string, string>>;
    }
  /** Merging the tree into base would conflict in these files; nothing changed. */
  | SquashConflict;

/** A conflict between base at `base` and the tree tip at `tip`. */
export type SquashConflict = {
  readonly kind: "conflict";
  readonly files: readonly string[];
  readonly base: string;
  readonly tip: string;
};

const OBJECT_ID = /^[0-9a-f]{40,64}$/;
const OWNED_BRANCH = /^(pi-canopy|canopy)\//;

async function shaOf(git: Git, repo: string, ref: string): Promise<string | undefined> {
  const result = await git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return result.kind === "ok" ? result.stdout.trim() : undefined;
}

/** `git merge-tree --write-tree` of `ours` and `theirs`: the tree id, or the conflicted files. */
export async function mergedTree(
  git: Git,
  repo: string,
  ours: string,
  theirs: string,
): Promise<{ readonly tree: string } | { readonly files: readonly string[] }> {
  const args = ["merge-tree", "--write-tree", "--name-only", "--no-messages", ours, theirs];
  const result = await git(repo, args);
  if (result.kind === "failed") throw noExit(args, result);
  const [tree = "", ...rest] = result.stdout.split("\n");
  if (!OBJECT_ID.test(tree.trim())) {
    const why = result.kind === "exit" ? result.stderr.trim() : "no tree id";
    throw new StepStop({ kind: "failed", message: `git merge-tree failed: ${why}` });
  }
  if (result.kind === "ok") return { tree: tree.trim() };
  if (result.exitCode !== 1) {
    throw new StepStop({ kind: "failed", message: `git merge-tree exited ${result.exitCode}` });
  }
  return { files: [...new Set(rest.map((line) => line.trim()).filter((line) => line !== ""))] };
}

/** Squash `featureBranch` into `baseBranch` as one commit with `message`. */
export function squashIntoBase(input: {
  readonly repoPath: string;
  readonly baseBranch: string;
  readonly featureBranch: string;
  /** Tree branches to record for cleanup; the feature branch is always recorded. */
  readonly branches: readonly string[];
  readonly message: string;
  readonly identity?: GitIdentity;
  readonly git?: Git;
  /**
   * Called with the squash commit and the recorded branches after the commit exists and before
   * base moves to it. A caller that stores the record here still has it when the process dies
   * between the move and its own bookkeeping.
   */
  readonly beforeMove?: (squash: SquashRecord) => Promise<void>;
}): Promise<SquashResult | StepFailure> {
  const git = input.git ?? defaultGit();
  return guarded(async (): Promise<SquashResult> => {
    const repo = await realpath(input.repoPath).catch(() => resolve(input.repoPath));
    const tip = await shaOf(git, repo, `refs/heads/${input.featureBranch}`);
    if (tip === undefined)
      throw new StepStop({
        kind: "failed",
        message: `Branch "${input.featureBranch}" does not exist.`,
      });
    const base = await shaOf(git, repo, `refs/heads/${input.baseBranch}`);
    if (base === undefined)
      throw new StepStop({
        kind: "failed",
        message: `Branch "${input.baseBranch}" does not exist.`,
      });
    if (await ask(git, repo, ["merge-base", "--is-ancestor", tip, base]))
      return { kind: "already_merged" };

    const holder = (await worktrees(git, repo)).find((each) => each.branch === input.baseBranch);
    if (holder !== undefined && holder.path !== repo)
      throw new StepStop({
        kind: "refused",
        message: `${input.baseBranch} is checked out in another worktree: ${holder.path}`,
      });
    if (holder !== undefined) {
      const status = await must(git, repo, ["status", "--porcelain"]);
      const files = status
        .split("\n")
        .filter((line) => line.length > 3)
        .map((line) => line.slice(3));
      if (files.length > 0)
        throw new StepStop({
          kind: "refused",
          message: "Main checkout has uncommitted changes.",
          files,
        });
    }

    const merged = await mergedTree(git, repo, base, tip);
    if ("files" in merged) return { kind: "conflict", files: merged.files, base, tip };
    const baseTree = (await must(git, repo, ["rev-parse", `${base}^{tree}`])).trim();
    if (merged.tree === baseTree) return { kind: "already_merged" };

    const branches: Record<string, string> = { [input.featureBranch]: tip };
    for (const branch of new Set(input.branches)) {
      if (!OWNED_BRANCH.test(branch) || branch === input.baseBranch) continue;
      const sha = await shaOf(git, repo, `refs/heads/${branch}`);
      if (sha === undefined) continue;
      if (await ask(git, repo, ["merge-base", "--is-ancestor", sha, tip])) branches[branch] = sha;
    }

    const identity = identityEnv(input.identity ?? DEFAULT_MERGE_IDENTITY);
    const commit = (
      await must(git, repo, ["commit-tree", merged.tree, "-p", base, "-m", input.message], identity)
    ).trim();
    // The squash holds exactly the tree tip merged with base.
    const tree = (await must(git, repo, ["rev-parse", `${commit}^{tree}`])).trim();
    if (tree !== merged.tree)
      throw new StepStop({ kind: "failed", message: "The squash commit's tree is not the merge." });
    await input.beforeMove?.({ commit, branches });
    const reflog = `canopy: squash ${input.featureBranch} into ${input.baseBranch}`;
    if (holder === undefined) {
      await must(git, repo, [
        "update-ref",
        "-m",
        reflog,
        `refs/heads/${input.baseBranch}`,
        commit,
        base,
      ]);
    } else {
      await must(git, repo, ["merge", "--ff-only", "--quiet", commit], identity);
    }
    return { kind: "squashed", commit, tip, branches };
  });
}

/**
 * The tree-done pre-check: whether squashing `featureBranch` into `baseBranch` would be clean.
 * Reads objects only; changes nothing.
 */
export function checkSquash(input: {
  readonly repoPath: string;
  readonly baseBranch: string;
  readonly featureBranch: string;
  readonly git?: Git;
}): Promise<{ readonly kind: "clean" | "already_merged" } | SquashConflict | StepFailure> {
  const git = input.git ?? defaultGit();
  return guarded(async () => {
    const repo = await realpath(input.repoPath).catch(() => resolve(input.repoPath));
    const tip = await shaOf(git, repo, `refs/heads/${input.featureBranch}`);
    const base = await shaOf(git, repo, `refs/heads/${input.baseBranch}`);
    if (tip === undefined || base === undefined)
      throw new StepStop({ kind: "failed", message: "The tree branch or base does not exist." });
    if (await ask(git, repo, ["merge-base", "--is-ancestor", tip, base]))
      return { kind: "already_merged" as const };
    const merged = await mergedTree(git, repo, base, tip);
    if ("files" in merged) return { kind: "conflict" as const, files: merged.files, base, tip };
    const baseTree = (await must(git, repo, ["rev-parse", `${base}^{tree}`])).trim();
    return { kind: merged.tree === baseTree ? ("already_merged" as const) : ("clean" as const) };
  });
}

/** Whether `baseBranch` contains `commit`; false when either is missing. */
export async function commitInBase(input: {
  readonly repoPath: string;
  readonly baseBranch: string;
  readonly commit: string;
  readonly git?: Git;
}): Promise<boolean> {
  const git = input.git ?? defaultGit();
  return ask(git, input.repoPath, [
    "merge-base",
    "--is-ancestor",
    input.commit,
    `refs/heads/${input.baseBranch}`,
  ]);
}

/** What cleanup knows about a squash: the commit and the branch shas recorded before it. */
export type SquashRecord = {
  readonly commit: string;
  readonly branches: Readonly<Record<string, string>>;
};

/**
 * Delete each recorded branch with `update-ref -d <ref> <sha>`, but only when base contains the
 * squash commit. A branch that moved since it was recorded, or that a worktree has checked out, is
 * kept. Returns the deleted and the kept branches.
 */
export function deleteSquashedBranches(input: {
  readonly repoPath: string;
  readonly baseBranch: string;
  readonly squash: SquashRecord;
  readonly git?: Git;
}): Promise<
  { readonly deleted: readonly string[]; readonly kept: readonly string[] } | StepFailure
> {
  const git = input.git ?? defaultGit();
  return guarded(async () => {
    const repo = await realpath(input.repoPath).catch(() => resolve(input.repoPath));
    const names = Object.keys(input.squash.branches).filter(
      (branch) => OWNED_BRANCH.test(branch) && branch !== input.baseBranch,
    );
    const landed = await ask(git, repo, [
      "merge-base",
      "--is-ancestor",
      input.squash.commit,
      `refs/heads/${input.baseBranch}`,
    ]);
    if (!landed) return { deleted: [], kept: names };
    const checkedOut = new Set((await worktrees(git, repo)).map((each) => each.branch));
    const deleted: string[] = [];
    const kept: string[] = [];
    for (const branch of names) {
      const sha = input.squash.branches[branch] ?? "";
      if (checkedOut.has(branch)) {
        kept.push(branch);
        continue;
      }
      if ((await shaOf(git, repo, `refs/heads/${branch}`)) === undefined) continue;
      const args = ["update-ref", "-d", `refs/heads/${branch}`, sha];
      const result = await git(repo, args);
      if (result.kind === "failed") throw noExit(args, result);
      (result.kind === "ok" ? deleted : kept).push(branch);
    }
    return { deleted, kept };
  });
}
