/**
 * Where a thread's preview runs (`.pi/plans/preview-spec.md`):
 *
 * - An open node with its own worktree runs in it, so hot reload shows the agent's edits.
 * - Any other thread runs at a commit, checked out in a scratch worktree of its own,
 *   `<dataDir>/scratch/<tree>/preview-<thread>`. The commit is the tip of the nearest branch that
 *   holds its work: the node's own until that landed, else an ancestor's, else what the checkout
 *   has at HEAD.
 *
 * Only reads the records and the node worktrees: a preview never creates a node's worktree.
 */
import { join, resolve } from "node:path";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { PreviewSource } from "@pi-canopy/shared/previews/preview";
import type { ThreadRecord, ThreadRecords } from "@/features/trees/records/thread-records";
import { ownWorktree } from "@/features/trees/sessions/node-folders";
import {
  addWorktree,
  canonicalPath,
  commitOf,
  removeWorktree,
} from "@/features/trees/worktrees/worktree-git";
import type { WorktreeRecords } from "@/features/trees/worktrees/worktree-records";
import { describeFailure, runGit } from "@/lib/git/run-git";
import { LOCKFILES, prepareDependencies } from "./scratch-deps";

export type PreviewTarget =
  | { readonly kind: "worktree"; readonly path: string }
  | {
      readonly kind: "commit";
      readonly repoPath: string;
      readonly scratchPath: string;
      readonly commit: string;
    };

export type PreparedSource = { readonly cwd: string; readonly source: PreviewSource };

export interface PreviewSources {
  /** Undefined when the thread has nothing to run: no such thread, or no commit in its folder. */
  targetOf(threadId: ThreadId): Promise<PreviewTarget | undefined>;
  /** Readies the thread's code to run a command in. Throws with a one-line reason. */
  prepare(input: {
    readonly threadId: ThreadId;
    readonly signal: AbortSignal;
    readonly log: (line: string) => void;
  }): Promise<PreparedSource>;
  /** How many commits a Refresh would move past `commit`; 0 when that is unknown. */
  behind(input: { readonly threadId: ThreadId; readonly commit: string }): Promise<number>;
  /** Removes a scratch worktree {@link prepare} made since this server started. */
  discard(threadId: ThreadId): Promise<void>;
}

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** True while the node still works in its worktree: its folder is cleaned up once it settles. */
export function isOpen(thread: Pick<ThreadRecord, "lifecycle">): boolean {
  return thread.lifecycle === "draft" || thread.lifecycle === "active";
}

export function createPreviewSources({
  records,
  worktrees,
  dataDir,
}: {
  records: Pick<ThreadRecords, "getThread" | "getTree">;
  worktrees: Pick<WorktreeRecords, "get">;
  dataDir: string;
}): PreviewSources {
  /** The scratch worktrees made since the server started, for `discard`. */
  const scratches = new Map<ThreadId, { readonly repoPath: string; readonly path: string }>();

  async function liveWorktree(thread: ThreadRecord): Promise<string | undefined> {
    const kind = ownWorktree(thread);
    if (kind === null || thread.worktreePath === null || !isOpen(thread)) return undefined;
    // Fails for a folder that is gone.
    const head = await commitOf(thread.worktreePath, "HEAD");
    return head === undefined ? undefined : thread.worktreePath;
  }

  async function newestCommit(thread: ThreadRecord, repoPath: string): Promise<string | undefined> {
    for (
      let at: ThreadRecord | undefined = thread;
      at !== undefined;
      at = at.parentId === null ? undefined : records.getThread(at.parentId)
    ) {
      const kind = ownWorktree(at);
      const made = kind === null ? undefined : worktrees.get({ threadId: at.id, kind });
      if (made === undefined || made.branch === null || made.landedAt !== null) continue;
      const tip = await commitOf(repoPath, `refs/heads/${made.branch}`);
      if (tip !== undefined) return tip;
    }
    return commitOf(repoPath, "HEAD");
  }

  const targetOf: PreviewSources["targetOf"] = async (threadId) => {
    const thread = records.getThread(threadId);
    const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
    if (thread === undefined || tree === undefined) return undefined;
    const live = await liveWorktree(thread);
    if (live !== undefined) return { kind: "worktree", path: live };
    if (!SAFE_SEGMENT.test(thread.treeId) || !SAFE_SEGMENT.test(threadId)) return undefined;
    const commit = await newestCommit(thread, tree.repo.path);
    if (commit === undefined) return undefined;
    const scratchPath = join(resolve(dataDir), "scratch", thread.treeId, `preview-${threadId}`);
    return { kind: "commit", repoPath: tree.repo.path, scratchPath, commit };
  };

  /** Puts the scratch worktree at `path` on `commit`; true when its dependencies must be set up. */
  async function checkOut(input: {
    readonly repoPath: string;
    readonly path: string;
    readonly commit: string;
  }): Promise<boolean> {
    const { repoPath, path, commit } = input;
    const added = await addWorktree({ repoPath, path, branch: null, startPoint: commit });
    if (added.kind === "failed") throw new Error(added.message);
    if (added.created) return true;
    const from = await commitOf(path, "HEAD");
    if (from === commit) return false;
    // `-e node_modules`: a linked one is a file to git, which a `node_modules/` ignore misses.
    for (const args of [
      ["checkout", "--quiet", "--detach", "--force", commit],
      ["clean", "-fd", "-e", "node_modules"],
    ]) {
      const result = await runGit({ cwd: path, args });
      if (result.kind !== "ok") throw new Error(describeFailure(args, result));
    }
    if (from === undefined) return true;
    const changed = await runGit({
      cwd: path,
      args: ["diff", "--name-only", from, commit, "--", ...LOCKFILES],
    });
    return changed.kind !== "ok" || changed.stdout.trim() !== "";
  }

  /** Scratches whose dependencies this server set up; an earlier one may have died half way. */
  const complete = new Set<string>();

  return {
    targetOf,

    async prepare({ threadId, signal, log }) {
      const target = await targetOf(threadId);
      if (target === undefined) throw new Error("This thread has no repo to run a preview in");
      if (target.kind === "worktree") {
        return { cwd: target.path, source: { kind: "worktree", path: target.path } };
      }
      const { repoPath, commit } = target;
      const path = await canonicalPath(target.scratchPath);
      signal.throwIfAborted();
      log(`[pi-canopy] Checking out ${commit.slice(0, 12)}`);
      scratches.set(threadId, { repoPath, path });
      const needsDependencies = await checkOut({ repoPath, path, commit });
      if (needsDependencies || !complete.has(path)) {
        complete.delete(path);
        await prepareDependencies({ checkout: repoPath, worktree: path, signal, log });
        complete.add(path);
      }
      return { cwd: path, source: { kind: "commit", commit, behind: 0 } };
    },

    async behind({ threadId, commit }) {
      const target = await targetOf(threadId);
      if (target?.kind !== "commit" || target.commit === commit) return 0;
      const args = ["rev-list", "--count", `${commit}..${target.commit}`];
      const counted = await runGit({ cwd: target.repoPath, args });
      return counted.kind === "ok" ? Number(counted.stdout.trim()) : 0;
    },

    async discard(threadId) {
      const scratch = scratches.get(threadId);
      if (scratch === undefined) return;
      const removed = await removeWorktree(scratch);
      if (removed.kind === "failed") throw new Error(removed.message);
      scratches.delete(threadId);
      complete.delete(scratch.path);
    },
  };
}
