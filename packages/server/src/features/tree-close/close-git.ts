/**
 * Close's git step for one build worktree: keep its uncommitted work as a WIP commit on its branch,
 * then remove the worktree and keep the branch (FR-26). Safe to run again: a clean worktree gets
 * no commit, and a worktree that is gone is skipped.
 *
 * Nothing here pushes, deletes a branch, or writes a ref other than the worktree's own branch.
 */
import { realpath } from "node:fs/promises";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { describeFailure, runGit } from "@/features/build/git";
import {
  DEFAULT_MERGE_IDENTITY,
  type GitIdentity,
  removeWorktree,
} from "@/features/build/worktrees";
import { isCommitSha, type CommitSha } from "@/lib/git/commit-sha";

export const WIP_SUBJECT = "wip: feature closed";
export const WIP_TRAILER = "Canopy-WIP: close";

export type ShelveResult =
  | {
      readonly kind: "ok";
      /** The WIP commit, when the worktree had uncommitted work. */
      readonly wip: CommitSha | undefined;
      readonly removed: boolean;
    }
  | { readonly kind: "failed"; readonly message: string };

/**
 * Whether `path` is the top of a git checkout. A leftover directory that is not one (a crash
 * between steps) gets no commit: git would find whatever repository encloses it.
 */
async function isCheckoutTop(path: string, context: Context): Promise<boolean> {
  const real = await realpath(path).catch(() => undefined);
  if (real === undefined) return false;
  const top = await runGit({ cwd: real, args: ["rev-parse", "--show-toplevel"], context });
  if (top.kind !== "ok") return false;
  const topReal = await realpath(top.stdout.trim()).catch(() => undefined);
  return topReal === real;
}

function identityEnv(identity: GitIdentity): Record<string, string> {
  return {
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  };
}

const STATUS_ARGS = ["status", "--porcelain", "--untracked-files=all"] as const;

/** Whether the worktree at `path` has anything uncommitted (an open merge shows as unmerged). */
async function isDirty(
  path: string,
  context: Context,
): Promise<boolean | { readonly failed: string }> {
  const status = await runGit({ cwd: path, args: STATUS_ARGS, context });
  if (status.kind !== "ok") return { failed: describeFailure(STATUS_ARGS, status) };
  return status.stdout.trim() !== "";
}

/** Commits everything in the worktree at `path` when it is dirty; undefined when it was clean. */
async function commitWip(
  path: string,
  identity: GitIdentity,
  context: Context,
): Promise<CommitSha | undefined | { readonly failed: string }> {
  const git = (args: readonly string[], env?: Record<string, string>) =>
    runGit({ cwd: path, args, context, ...(env === undefined ? {} : { env }) });
  const dirty = await isDirty(path, context);
  if (dirty !== true) return dirty === false ? undefined : dirty;
  const addArgs = ["add", "--all"];
  const added = await git(addArgs);
  if (added.kind !== "ok") return { failed: describeFailure(addArgs, added) };
  const commitArgs = ["commit", "--no-verify", "--quiet", "-m", WIP_SUBJECT, "-m", WIP_TRAILER];
  const committed = await git(commitArgs, identityEnv(identity));
  if (committed.kind !== "ok") return { failed: describeFailure(commitArgs, committed) };
  const headArgs = ["rev-parse", "HEAD"];
  const head = await git(headArgs);
  if (head.kind !== "ok") return { failed: describeFailure(headArgs, head) };
  const sha = head.stdout.trim();
  return isCommitSha(sha) ? sha : { failed: `git rev-parse HEAD printed "${sha}"` };
}

/** Keep the worktree's work as a WIP commit, then remove the worktree. The branch stays. */
export async function shelveWorktree(input: {
  readonly repoPath: string;
  readonly path: string;
  readonly identity?: GitIdentity;
  readonly context?: Context;
  /** Make no WIP commit: a dirty worktree stays and the result is `failed`. */
  readonly onlyWhenClean?: boolean;
}): Promise<ShelveResult> {
  const context = input.context ?? BACKGROUND_CONTEXT;
  let wip: CommitSha | undefined;
  if (await isCheckoutTop(input.path, context)) {
    if (input.onlyWhenClean === true) {
      const dirty = await isDirty(input.path, context);
      if (dirty !== false) {
        const why = dirty === true ? "has uncommitted changes or an open merge" : dirty.failed;
        return { kind: "failed", message: `${input.path} ${why}; kept.` };
      }
    }
    const committed = await commitWip(
      input.path,
      input.identity ?? DEFAULT_MERGE_IDENTITY,
      context,
    );
    if (typeof committed === "object") return { kind: "failed", message: committed.failed };
    wip = committed;
  }
  const removed = await removeWorktree({ repoPath: input.repoPath, path: input.path, context });
  if (removed.kind !== "ok") return removed;
  return { kind: "ok", wip, removed: removed.removed };
}
