/**
 * Tree workflow U4b, base drift: after a node lands on the tree branch, merge the tree's base
 * branch (usually main) into it when the merge is clean, with no worktree and no model call.
 *
 * `git merge-tree --write-tree` (git 2.38+) builds the merged tree from objects only, then
 * `commit-tree` and `update-ref <new> <old>` move the tree branch under its landing lock. The
 * compare-and-swap in `update-ref` refuses if anything else moved the branch meanwhile.
 *
 * A conflict changes nothing: the caller records it, and tree done handles it (plan section 6).
 */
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
import type { LandingLocks, LandingTarget } from "./landing";

export type BaseMerge =
  /** The tree branch already contains base. */
  | { readonly kind: "up_to_date" }
  | { readonly kind: "merged"; readonly sha: string }
  /** Merging base would conflict in these files; nothing changed. */
  | { readonly kind: "conflict"; readonly files: readonly string[] }
  /** A worktree has the tree branch checked out; moving the ref would desync it. */
  | { readonly kind: "checked_out"; readonly path: string };

const OBJECT_ID = /^[0-9a-f]{40,64}$/;

export function mergeBaseIntoTree(input: {
  readonly target: LandingTarget;
  readonly base: string;
  readonly locks: LandingLocks;
  readonly identity?: GitIdentity;
  readonly git?: Git;
}): Promise<BaseMerge | StepFailure> {
  const git = input.git ?? defaultGit();
  const { target } = input;
  const repo = target.repoPath;
  return input.locks.hold(target, () =>
    guarded(async (): Promise<BaseMerge> => {
      const tip = (
        await must(git, repo, ["rev-parse", `refs/heads/${target.branch}^{commit}`])
      ).trim();
      const base = (
        await must(git, repo, ["rev-parse", `refs/heads/${input.base}^{commit}`])
      ).trim();
      if (await ask(git, repo, ["merge-base", "--is-ancestor", base, tip])) {
        return { kind: "up_to_date" };
      }
      const checkedOut = (await worktrees(git, repo)).find((each) => each.branch === target.branch);
      if (checkedOut !== undefined) return { kind: "checked_out", path: checkedOut.path };
      const args = ["merge-tree", "--write-tree", "--name-only", "--no-messages", tip, base];
      const result = await git(repo, args);
      if (result.kind === "failed") throw noExit(args, result);
      const [tree = "", ...rest] = result.stdout.split("\n");
      if (!OBJECT_ID.test(tree.trim())) {
        const why = result.kind === "exit" ? result.stderr.trim() : "no tree id";
        throw new StepStop({ kind: "failed", message: `git merge-tree failed: ${why}` });
      }
      if (result.kind === "exit") {
        if (result.exitCode !== 1) {
          throw new StepStop({
            kind: "failed",
            message: `git merge-tree exited ${result.exitCode}`,
          });
        }
        const files = [...new Set(rest.map((line) => line.trim()).filter((line) => line !== ""))];
        return { kind: "conflict", files };
      }
      const identity = identityEnv(input.identity ?? DEFAULT_MERGE_IDENTITY);
      const message = `canopy: merge ${input.base} into ${target.branch}`;
      const sha = (
        await must(
          git,
          repo,
          ["commit-tree", tree.trim(), "-p", tip, "-p", base, "-m", message],
          identity,
        )
      ).trim();
      await must(git, repo, ["update-ref", "-m", message, `refs/heads/${target.branch}`, sha, tip]);
      return { kind: "merged", sha };
    }),
  );
}
