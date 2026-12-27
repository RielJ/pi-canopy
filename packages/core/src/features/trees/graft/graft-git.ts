/**
 * The git steps of a graft (CP6c): squash a feature branch into its base branch as one commit.
 *
 * `git merge-tree --write-tree` builds the merged tree from objects only, so a conflict changes
 * nothing. A clean result becomes one `commit-tree` whose only parent is base. Base then moves:
 *
 * - checked out nowhere: `update-ref <new> <old>`, which refuses if base moved meanwhile;
 * - checked out in the project path with a clean status: `merge --ff-only`, which also updates the
 *   files there;
 * - checked out in another worktree, or the project path has uncommitted changes: refused.
 *
 * Before squashing, every core branch the feature tip contains is recorded with its sha: after a
 * squash `git branch -d` refuses them (base has no ancestry link), so a later cleanup deletes each
 * with `update-ref -d <ref> <recorded sha>`, which keeps a branch that moved since.
 */
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { describeFailure, type GitResult, runGit } from "@/lib/git/run-git";
import { repairWorkFolders } from "../worktrees/work-folder-files";
import { registeredWorktrees } from "../worktrees/worktree-git";
import { BRANCH_PREFIX } from "../worktrees/worktrees";

export type SquashResult =
  /**
   * Base already holds everything on the feature branch; nothing changed. `squash` names base's tip,
   * so work that reaches the branch later is told apart from this.
   */
  | { readonly kind: "already_merged"; readonly squash: SquashRecord }
  | {
      readonly kind: "squashed";
      /** The squash commit, now base's tip. */
      readonly commit: string;
      /** Each core branch the feature tip contains, with its sha before the squash. */
      readonly branches: Readonly<Record<string, string>>;
    }
  /** Merging into base would conflict in these files; nothing changed. */
  | { readonly kind: "conflict"; readonly files: readonly string[] }
  /** Base cannot move now; `files` names what is in the way when files are. */
  | { readonly kind: "refused"; readonly message: string; readonly files?: readonly string[] }
  | { readonly kind: "failed"; readonly message: string };

/** What a graft records before base moves, so a restart in between still knows the branches. */
export type SquashRecord = {
  readonly commit: string;
  readonly branches: Readonly<Record<string, string>>;
};

const OBJECT_ID = /^[0-9a-f]{40,64}$/;
const COMMIT_IDENTITY = {
  GIT_AUTHOR_NAME: "pi-canopy",
  GIT_AUTHOR_EMAIL: "pi-canopy@localhost",
  GIT_COMMITTER_NAME: "pi-canopy",
  GIT_COMMITTER_EMAIL: "pi-canopy@localhost",
} as const;

/** A step that stops the graft with this result. */
class Stop extends Error {
  constructor(readonly result: Exclude<SquashResult, { kind: "squashed" | "already_merged" }>) {
    super(result.kind === "conflict" ? "conflict" : result.message);
  }
}

const fail = (message: string): Stop => new Stop({ kind: "failed", message });

async function must(
  cwd: string,
  args: readonly string[],
  env?: Readonly<Record<string, string>>,
): Promise<string> {
  const result = await runGit({ cwd, args, ...(env === undefined ? {} : { env }) });
  if (result.kind !== "ok") throw fail(describeFailure(args, result));
  return result.stdout;
}

/** Exit 0 is yes and exit 1 is no; anything else is a failure. */
async function ask(cwd: string, args: readonly string[]): Promise<boolean> {
  const result: GitResult = await runGit({ cwd, args });
  if (result.kind === "ok") return true;
  if (result.kind === "exit" && result.exitCode === 1) return false;
  throw fail(describeFailure(args, result));
}

async function shaOf(repo: string, ref: string): Promise<string | undefined> {
  const result = await runGit({
    cwd: repo,
    args: ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
  });
  return result.kind === "ok" ? result.stdout.trim() : undefined;
}

async function mergedTree(
  repo: string,
  ours: string,
  theirs: string,
  mergeBase: string | undefined,
): Promise<{ readonly tree: string } | { readonly files: readonly string[] }> {
  const args = [
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    ...(mergeBase === undefined ? [] : [`--merge-base=${mergeBase}`]),
    ours,
    theirs,
  ];
  const result = await runGit({ cwd: repo, args });
  if (result.kind === "failed") throw fail(describeFailure(args, result));
  const [tree = "", ...rest] = result.stdout.split("\n");
  if (!OBJECT_ID.test(tree.trim())) {
    throw fail(`git merge-tree failed: ${result.kind === "exit" ? result.stderr : "no tree id"}`);
  }
  if (result.kind === "ok") return { tree: tree.trim() };
  if (result.exitCode !== 1) throw fail(`git merge-tree exited ${result.exitCode}`);
  return { files: [...new Set(rest.map((line) => line.trim()).filter((line) => line !== ""))] };
}

/** Whether `baseBranch` contains `commit`; false when either is missing. */
export async function commitInBase(input: {
  readonly repoPath: string;
  readonly baseBranch: string;
  readonly commit: string;
}): Promise<boolean> {
  const result = await runGit({
    cwd: input.repoPath,
    args: ["merge-base", "--is-ancestor", input.commit, `refs/heads/${input.baseBranch}`],
  });
  return result.kind === "ok";
}

/**
 * Where a graft after an earlier one starts from: the feature tip that one squashed. Git knows no
 * link between the squash and the branch, so it would merge the squashed work again, and conflict
 * where later work changed the same lines. Undefined when git's own merge base is right: the branch
 * holds the squash commit (it was cut from it, or merged base), or no longer holds that tip.
 */
async function lastSquashedTip(
  repo: string,
  tip: string,
  featureBranch: string,
  prior: SquashRecord | undefined,
): Promise<string | undefined> {
  const before = prior?.branches[featureBranch];
  if (prior === undefined || before === undefined) return undefined;
  if (await ask(repo, ["merge-base", "--is-ancestor", prior.commit, tip])) return undefined;
  return (await ask(repo, ["merge-base", "--is-ancestor", before, tip])) ? before : undefined;
}

/** Each core branch `tip` contains, the feature's own included, with its sha. */
async function branchesIn(
  repo: string,
  tip: string,
  input: {
    readonly featureBranch: string;
    readonly baseBranch: string;
    readonly branches: readonly string[];
  },
): Promise<Record<string, string>> {
  const branches: Record<string, string> = { [input.featureBranch]: tip };
  for (const name of new Set(input.branches)) {
    if (!name.startsWith(BRANCH_PREFIX) || name === input.baseBranch) continue;
    const sha = await shaOf(repo, `refs/heads/${name}`);
    if (sha !== undefined && (await ask(repo, ["merge-base", "--is-ancestor", sha, tip]))) {
      branches[name] = sha;
    }
  }
  return branches;
}

/** Squash `featureBranch` into `baseBranch` as one commit with `message`. */
export async function squashIntoBase(input: {
  readonly repoPath: string;
  readonly baseBranch: string;
  readonly featureBranch: string;
  /** The tree's other branches; each one the feature tip contains is recorded for cleanup. */
  readonly branches: readonly string[];
  readonly message: string;
  /** The tree's last squash, when base holds it. */
  readonly prior?: SquashRecord | undefined;
  /** Called with the squash commit after it exists and before base moves to it. */
  readonly beforeMove?: (squash: SquashRecord) => void;
}): Promise<SquashResult> {
  try {
    const repo = await realpath(input.repoPath).catch(() => resolve(input.repoPath));
    const tip = await shaOf(repo, `refs/heads/${input.featureBranch}`);
    if (tip === undefined) throw fail(`Branch "${input.featureBranch}" does not exist.`);
    const base = await shaOf(repo, `refs/heads/${input.baseBranch}`);
    if (base === undefined) throw fail(`Branch "${input.baseBranch}" does not exist.`);
    const alreadyMerged = async (): Promise<SquashResult> => ({
      kind: "already_merged",
      squash: { commit: base, branches: await branchesIn(repo, tip, input) },
    });
    if (await ask(repo, ["merge-base", "--is-ancestor", tip, base])) return await alreadyMerged();

    const listed = await registeredWorktrees(repo);
    if (typeof listed === "string") throw fail(listed);
    const baseRef = `refs/heads/${input.baseBranch}`;
    const holder = listed.find((each) => each.branchRef === baseRef);
    if (holder !== undefined && (await realpath(holder.path).catch(() => holder.path)) !== repo) {
      throw new Stop({
        kind: "refused",
        message: `${input.baseBranch} is checked out in another worktree: ${holder.path}`,
      });
    }
    if (holder !== undefined) {
      await repairWorkFolders(repo);
      const status = await must(repo, ["status", "--porcelain"]);
      const files = status
        .split("\n")
        .filter((line) => line.length > 3)
        .map((line) => line.slice(3));
      if (files.length > 0) {
        throw new Stop({
          kind: "refused",
          message: "Main checkout has uncommitted changes.",
          files,
        });
      }
    }

    const since = await lastSquashedTip(repo, tip, input.featureBranch, input.prior);
    const merged = await mergedTree(repo, base, tip, since);
    if ("files" in merged) return { kind: "conflict", files: merged.files };
    const baseTree = (await must(repo, ["rev-parse", `${base}^{tree}`])).trim();
    if (merged.tree === baseTree) return await alreadyMerged();
    const branches = await branchesIn(repo, tip, input);
    const commit = (
      await must(
        repo,
        ["commit-tree", merged.tree, "-p", base, "-m", input.message],
        COMMIT_IDENTITY,
      )
    ).trim();
    const tree = (await must(repo, ["rev-parse", `${commit}^{tree}`])).trim();
    if (tree !== merged.tree) throw fail("The squash commit's tree is not the merge.");
    input.beforeMove?.({ commit, branches });
    if (holder === undefined) {
      await must(repo, [
        "update-ref",
        "-m",
        `canopy: squash ${input.featureBranch} into ${input.baseBranch}`,
        baseRef,
        commit,
        base,
      ]);
    } else {
      await must(repo, ["merge", "--ff-only", "--quiet", commit], COMMIT_IDENTITY);
    }
    return { kind: "squashed", commit, branches };
  } catch (error) {
    if (error instanceof Stop) return error.result;
    throw error;
  }
}
