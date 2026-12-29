/**
 * The git steps that put a build child's work on its parent's branch (the target):
 *
 * 1. {@link commitWork} stages the conflicted files the child resolved and commits what it left
 *    uncommitted.
 * 2. The target's tip is merged into the child's worktree. A conflict stays open there, for the
 *    child to resolve.
 * 3. The caller's `check` runs on the child's commit, without the lock: it can take minutes.
 * 4. The target moves to the child's commit: with `update-ref <new> <old>` when no worktree has it
 *    checked out, with `merge --ff-only` in the target owner's own folder when that is clean.
 *    Checked out anywhere else, or with uncommitted changes, it does not move.
 *
 * One landing at a time per target, except during 3. When the target moved meanwhile, its new tip is
 * merged first, and the commit that gives is checked again. Only a checked commit lands. Somebody
 * outside canopy can also move the target right before 4; the move then refuses and starts over.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describeFailure, runGit } from "@/lib/git/run-git";
import type { KeyedLock } from "@/lib/keyed-lock";
import { repairWorkFolders } from "../worktrees/work-folder-files";
import { commitOf, registeredWorktrees } from "../worktrees/worktree-git";

/** The branch a child lands on. */
export type LandingTarget = {
  readonly repoPath: string;
  readonly branch: string;
  /** The folder of the node that owns the branch; it may move together with the branch. */
  readonly ownerPath: string;
};

type Conflict = { readonly kind: "conflict"; readonly files: readonly string[] };
type Failed = { readonly kind: "failed"; readonly message: string };

export type LandResult =
  /** The target holds the child's work; `sha` is its tip. */
  | { readonly kind: "landed"; readonly sha: string }
  /** The child's worktree has these files in conflict. */
  | Conflict
  /** The target is checked out at `path` and cannot move there. The child's work is committed. */
  | { readonly kind: "checked_out"; readonly path: string; readonly dirty: boolean }
  | Failed;

/** The child's commit `sha` holds the target's tip and can land. */
export type ReadyToLand = {
  readonly kind: "ready";
  readonly sha: string;
  readonly tip: string;
};

const MAX_ATTEMPTS = 3;
/** Each round means that the target moved, or that the check itself changed files. */
const MAX_CHECK_ROUNDS = 5;
const COMMIT_IDENTITY = {
  GIT_AUTHOR_NAME: "pi-canopy",
  GIT_AUTHOR_EMAIL: "pi-canopy@localhost",
  GIT_COMMITTER_NAME: "pi-canopy",
  GIT_COMMITTER_EMAIL: "pi-canopy@localhost",
} as const;
/** A conflict marker git writes at the start of a line. */
const CONFLICT_MARKER = /^(?:<{7}|>{7})(?: |\r?$)/m;

/** A git call that failed in a way no step handles. */
class GitFailure extends Error {}

async function must(cwd: string, args: readonly string[]): Promise<string> {
  const result = await runGit({ cwd, args, env: COMMIT_IDENTITY });
  if (result.kind !== "ok") throw new GitFailure(describeFailure(args, result));
  return result.stdout;
}

/** Exit 0 is yes and exit 1 is no; anything else is a failure. */
async function ask(cwd: string, args: readonly string[]): Promise<boolean> {
  const result = await runGit({ cwd, args });
  if (result.kind === "ok") return true;
  if (result.kind === "exit" && result.exitCode === 1) return false;
  throw new GitFailure(describeFailure(args, result));
}

const contains = (cwd: string, commit: string, ancestor: string): Promise<boolean> =>
  ask(cwd, ["merge-base", "--is-ancestor", ancestor, commit]);

async function guarded<T>(steps: () => Promise<T>): Promise<T | Failed> {
  try {
    return await steps();
  } catch (error) {
    if (error instanceof GitFailure) return { kind: "failed", message: error.message };
    throw error;
  }
}

async function mustCommitOf(cwd: string, ref: string): Promise<string> {
  const sha = await commitOf(cwd, ref);
  if (sha === undefined) throw new GitFailure(`${ref} does not name a commit in ${cwd}.`);
  return sha;
}

async function unmergedFiles(worktree: string): Promise<string[]> {
  const out = await must(worktree, ["diff", "--name-only", "--diff-filter=U", "-z"]);
  return out.split("\0").filter((file) => file !== "");
}

const isMerging = async (worktree: string): Promise<boolean> =>
  (await commitOf(worktree, "MERGE_HEAD")) !== undefined;

/** Whether the folder has exactly `sha`, with nothing changed in it. */
export async function isCleanAt(worktree: string, sha: string): Promise<boolean> {
  if ((await commitOf(worktree, "HEAD")) !== sha) return false;
  const status = await runGit({ cwd: worktree, args: ["status", "--porcelain"] });
  return status.kind === "ok" && status.stdout.trim() === "";
}

const isDirty = async (worktree: string): Promise<boolean> =>
  (await must(worktree, ["status", "--porcelain"])).trim() !== "";

async function hasMarkers(path: string): Promise<boolean> {
  // A conflicted file the child deleted is resolved.
  const text = await readFile(path, "utf8").catch(() => undefined);
  return text !== undefined && CONFLICT_MARKER.test(text);
}

async function commitAll(worktree: string, message: string): Promise<Conflict | undefined> {
  await repairWorkFolders(worktree);
  const marked: string[] = [];
  for (const file of await unmergedFiles(worktree)) {
    if (await hasMarkers(join(worktree, file))) marked.push(file);
  }
  if (marked.length > 0) return { kind: "conflict", files: marked };
  const merging = await isMerging(worktree);
  if (!merging && !(await isDirty(worktree))) return undefined;
  await must(worktree, ["add", "--all"]);
  if (merging) {
    await must(worktree, ["commit", "--no-verify", "--quiet", "--no-edit"]);
  } else if (!(await ask(worktree, ["diff", "--cached", "--quiet"]))) {
    await must(worktree, ["commit", "--no-verify", "--quiet", "-m", message]);
  }
  return undefined;
}

/**
 * Commits everything in the worktree, a merge the child resolved included. Files that still have
 * conflict markers are a `conflict`, and nothing is committed.
 */
export function commitWork(input: {
  readonly worktree: string;
  readonly message: string;
}): Promise<{ readonly kind: "committed" } | Conflict | Failed> {
  return guarded(
    async () => (await commitAll(input.worktree, input.message)) ?? { kind: "committed" as const },
  );
}

/** Merges `tip` into the clean worktree. */
async function mergeInto(
  worktree: string,
  tip: string,
  branch: string,
): Promise<Conflict | undefined> {
  if (await contains(worktree, "HEAD", tip)) return undefined;
  const args = [
    "merge",
    "--no-edit",
    "--no-verify",
    "--quiet",
    "-m",
    `Merge ${branch} into this node`,
    tip,
  ];
  const merged = await runGit({ cwd: worktree, args, env: COMMIT_IDENTITY });
  if (merged.kind === "ok") return undefined;
  const files = merged.kind === "exit" ? await unmergedFiles(worktree) : [];
  if (files.length === 0) throw new GitFailure(describeFailure(args, merged));
  return { kind: "conflict", files };
}

/** A branch canopy just moved, or is merging into, and the files that brings to it. */
export type BranchMove =
  | { readonly branch: "child"; readonly files: readonly string[] }
  | {
      readonly branch: "target";
      readonly files: readonly string[];
      /** Its commit before and after. */
      readonly from: string;
      readonly to: string;
    };

async function filesIn(cwd: string, range: string): Promise<string[]> {
  const out = await must(cwd, ["diff", "--name-only", "--no-renames", "-z", range, "--"]);
  return out.split("\0").filter((file) => file !== "");
}

/** Lands the child's worktree on the target. Safe to run again after any result. */
export async function landBranch(input: {
  readonly worktree: string;
  readonly target: LandingTarget;
  /** The commit message for what the child left uncommitted. */
  readonly message: string;
  /** Shared by every landing of the server. */
  readonly lock: KeyedLock;
  readonly onMove?: (move: BranchMove) => void;
  /** Whether the commit may land. `held` when it says no. Absent: every commit may. */
  readonly check?: (ready: ReadyToLand) => Promise<boolean>;
}): Promise<LandResult | { readonly kind: "held" }> {
  const { worktree, target, onMove, check } = input;
  const { repoPath, branch, ownerPath } = target;
  const ref = `refs/heads/${branch}`;

  const attempt = async (checked: string | undefined): Promise<LandResult | ReadyToLand> => {
    const tip = await mustCommitOf(repoPath, ref);
    // Read before each move: a landing that happened must not fail on this.
    const brought = await filesIn(worktree, `HEAD...${tip}`);
    const conflict = await mergeInto(worktree, tip, branch);
    onMove?.({ branch: "child", files: brought });
    if (conflict !== undefined) return conflict;
    const sha = await mustCommitOf(worktree, "HEAD");
    // The child changed nothing, or an earlier landing got this far.
    if (sha === tip) return { kind: "landed", sha };
    if (check !== undefined && sha !== checked) return { kind: "ready", sha, tip };

    const listed = await registeredWorktrees(repoPath);
    if (typeof listed === "string") throw new GitFailure(listed);
    const holders = listed.filter((each) => each.branchRef === ref).map((each) => each.path);
    const elsewhere = holders.find((path) => path !== ownerPath);
    if (elsewhere !== undefined) return { kind: "checked_out", path: elsewhere, dirty: false };
    const landing = await filesIn(worktree, `${tip}..${sha}`);
    if (holders.length === 0) {
      await must(repoPath, ["update-ref", "-m", `canopy: land ${sha}`, ref, sha, tip]);
      onMove?.({ branch: "target", files: landing, from: tip, to: sha });
      return { kind: "landed", sha };
    }
    if ((await isDirty(ownerPath)) || (await isMerging(ownerPath))) {
      return { kind: "checked_out", path: ownerPath, dirty: true };
    }
    await must(ownerPath, ["merge", "--ff-only", "--quiet", sha]);
    onMove?.({ branch: "target", files: landing, from: tip, to: sha });
    return { kind: "landed", sha };
  };

  const inLock = (checked: string | undefined): Promise<LandResult | ReadyToLand> =>
    input.lock(`${repoPath}\0${branch}`, () =>
      guarded(async (): Promise<LandResult | ReadyToLand> => {
        const conflict = await commitAll(worktree, input.message);
        if (conflict !== undefined) return conflict;
        for (let tries = 1; ; tries += 1) {
          const before = await mustCommitOf(repoPath, ref);
          try {
            return await attempt(checked);
          } catch (error) {
            // Only a target that moved meanwhile is worth another try.
            const moved = (await commitOf(repoPath, ref)) !== before;
            if (!(error instanceof GitFailure) || !moved || tries >= MAX_ATTEMPTS) throw error;
          }
        }
      }),
    );

  let checked: string | undefined;
  for (let round = 0; round <= MAX_CHECK_ROUNDS; round += 1) {
    const result = await inLock(checked);
    if (result.kind !== "ready") return result;
    if (check !== undefined && !(await check(result))) return { kind: "held" };
    checked = result.sha;
  }
  return {
    kind: "failed",
    message:
      `After ${MAX_CHECK_ROUNDS} checks the work still changed each time: \`${branch}\` moved ` +
      "meanwhile, or a check writes files that git does not ignore.",
  };
}

export type MergedStart =
  | { readonly kind: "ok"; readonly sha: string }
  | { readonly kind: "conflict"; readonly branch: string; readonly files: readonly string[] }
  | Failed;

/**
 * A commit that holds `base` and every one of `branches`: `base` itself when it already does. Built
 * from objects only, so a conflict leaves nothing behind. A branch that is gone is skipped.
 */
export function mergeBranches(input: {
  readonly repoPath: string;
  /** A commit sha. */
  readonly base: string;
  readonly branches: readonly string[];
}): Promise<MergedStart> {
  const { repoPath, base, branches } = input;
  return guarded(async (): Promise<MergedStart> => {
    let sha = base;
    for (const branch of branches) {
      const tip = await commitOf(repoPath, `refs/heads/${branch}`);
      if (tip === undefined || (await contains(repoPath, sha, tip))) continue;
      const args = ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", sha, tip];
      const merged = await runGit({ cwd: repoPath, args });
      if (merged.kind === "failed" || (merged.kind === "exit" && merged.exitCode !== 1)) {
        throw new GitFailure(describeFailure(args, merged));
      }
      const [tree = "", ...files] = merged.stdout.split("\0").filter((field) => field !== "");
      if (merged.kind === "exit") {
        if (files.length === 0) throw new GitFailure(describeFailure(args, merged));
        return { kind: "conflict", branch, files: [...new Set(files)] };
      }
      const message = `Merge ${branch} into a node that depends on it`;
      sha = (
        await must(repoPath, ["commit-tree", tree, "-p", sha, "-p", tip, "-m", message])
      ).trim();
    }
    return { kind: "ok", sha };
  });
}
