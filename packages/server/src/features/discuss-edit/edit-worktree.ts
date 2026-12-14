/**
 * Tree-roles §4.4: a Discuss node's edit worktree.
 *
 * - FR-DE2: the first `write`, `edit` or `bash` promotes a plain root, then creates the node's
 *   edit branch and worktree from its landing target's head (FR-DE4). The feature HEAD edits its
 *   feature branch in the feature's integration worktree instead (FR-R6).
 * - FR-DE3: from then on the read tools read that worktree (`snapshot`), and the run has no turn
 *   cap.
 */
import { copyFile, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { configure, type Harness } from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { runGit } from "@/features/build/git";
import { buildLocation } from "@/features/build/naming";
import { DEFAULT_MERGE_IDENTITY, ensureWorktree } from "@/features/build/worktrees";
import { identityEnv, integrationPath } from "@/features/feature-roots/merge/feature-git";
import type { RootPromoter } from "@/features/feature-roots/promote/promote-root";
import { ThreadDocs } from "@/features/threads/thread-docs";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { type CommitSha, isCommitSha } from "@/lib/git/commit-sha";
import { createKeyedLock } from "@/lib/keyed-lock";
import { editTargetOf } from "./edit-target";

export type DiscussEditRecord = NonNullable<ThreadDoc["discussEdit"]>;

export type EnsureEdit =
  | { readonly kind: "ready"; readonly edit: DiscussEditRecord; readonly created: boolean }
  | { readonly kind: "refused"; readonly reason: string };

export type EditWorktreeDeps = {
  readonly harness: Pick<Harness, "commit">;
  readonly projection: Pick<ThreadProjection, "thread" | "threads">;
  readonly promote: RootPromoter;
  readonly dataDir: string;
  readonly context: Context;
};

export type EditWorktrees = {
  /** FR-DE2: the node's edit worktree, created on the first call. */
  ensure(threadId: string): Promise<EnsureEdit>;
  /** The node's edit record when its worktree exists; undefined before its first edit. */
  current(threadId: string): DiscussEditRecord | undefined;
};

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function headOf(worktree: string, context: Context): Promise<CommitSha | undefined> {
  const head = await runGit({ cwd: worktree, args: ["rev-parse", "HEAD"], context });
  const sha = head.kind === "ok" ? head.stdout.trim() : "";
  return isCommitSha(sha) ? sha : undefined;
}

export function createEditWorktrees(deps: () => EditWorktreeDeps): EditWorktrees {
  const lock = createKeyedLock();

  function current(threadId: string): DiscussEditRecord | undefined {
    return deps().projection.thread(threadId)?.doc.discussEdit;
  }

  async function create(threadId: string): Promise<EnsureEdit> {
    const { harness, projection, promote, dataDir, context } = deps();
    const thread = projection.thread(threadId);
    if (thread === undefined || thread.doc.deletedAt !== undefined) {
      return { kind: "refused", reason: "This thread no longer exists." };
    }
    const existing = thread.doc.discussEdit;
    if (existing !== undefined && (await isDirectory(existing.worktree))) {
      return { kind: "ready", edit: existing, created: false };
    }
    const rootId = thread.doc.rootId;
    const root = projection.thread(rootId)?.doc;
    const repoPath = root?.repo?.path;
    if (root === undefined || repoPath === undefined) {
      return { kind: "refused", reason: "This tree has no repository, so it cannot be edited." };
    }
    let featureBranch = root.featureBranch;
    if (featureBranch === undefined) {
      // FR-DE2 → FR-R2: the first edit promotes a plain root.
      const promoted = await promote(rootId);
      if (promoted.kind === "failed") {
        return {
          kind: "refused",
          reason: `Could not create the feature branch: ${promoted.message}`,
        };
      }
      featureBranch =
        promoted.kind === "promoted"
          ? promoted.featureBranch
          : projection.thread(rootId)?.doc.featureBranch;
    }
    if (featureBranch === undefined) {
      return {
        kind: "refused",
        reason: "This tree has no feature branch, so edits have nowhere to land.",
      };
    }
    const branchOfRoot = featureBranch;
    const lookup = (id: string) => {
      const doc = projection.thread(id)?.doc;
      return id === rootId && doc !== undefined ? { ...doc, featureBranch: branchOfRoot } : doc;
    };
    const self = lookup(threadId) ?? thread.doc;
    const target = editTargetOf({ threadId, doc: self, lookup });
    if (target.kind === "none") return { kind: "refused", reason: target.reason };
    let location: { path: string; branch: string; base: string };
    if (target.kind === "in_place") {
      location = {
        path: integrationPath({ dataDir, rootId, featureBranch: target.branch }),
        branch: target.branch,
        base: target.branch,
      };
    } else {
      const named = buildLocation({ dataDir, rootId, threadId, title: thread.doc.title });
      if (named.kind === "invalid") return { kind: "refused", reason: named.message };
      location = { path: named.path, branch: named.branch, base: target.target };
    }
    const ready = await ensureWorktree({
      repoPath,
      path: location.path,
      branch: location.branch,
      base: location.base,
      dependencies: [],
      context,
    });
    if (ready.kind !== "ready") {
      return {
        kind: "refused",
        reason:
          ready.kind === "failed"
            ? `Could not create the edit worktree: ${ready.message}`
            : `Could not create the edit worktree: ${ready.dependency} conflicted.`,
      };
    }
    const forkSha = await headOf(ready.path, context);
    if (forkSha === undefined) {
      return { kind: "refused", reason: "Could not read the edit worktree's commit." };
    }
    const edit: DiscussEditRecord = {
      worktree: ready.path,
      branch: ready.branch,
      target: location.base,
      forkSha,
    };
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, threadId, thread.doc);
      row.discussEdit = edit;
      // FR-DE3: a node that edits has no turn cap while its worktree exists.
      await configure(tx, thread.conversationId, { maxTurns: null });
    }, context);
    return { kind: "ready", edit, created: true };
  }

  return {
    current,
    ensure: (threadId) => lock(threadId, () => create(threadId)),
  };
}

/**
 * FR-DE3: a commit holding the worktree's current files, tracked and untracked (not ignored),
 * for the git-backed read tools. A clean worktree gives its HEAD. The commit is written to the
 * shared object database and referenced by nothing, so `git gc` collects it later.
 */
export async function worktreeSnapshot(
  worktree: string,
  context: Context,
): Promise<CommitSha | undefined> {
  // Every Discuss-edit tool call pays for these two, and neither needs the other's answer.
  const [head, status] = await Promise.all([
    headOf(worktree, context),
    runGit({ cwd: worktree, args: ["status", "--porcelain"], context }),
  ]);
  if (head === undefined || status.kind !== "ok") return undefined;
  if (status.stdout.trim() === "") return head;
  const indexPath = await runGit({
    cwd: worktree,
    args: ["rev-parse", "--path-format=absolute", "--git-path", "index"],
    context,
  });
  if (indexPath.kind !== "ok") return undefined;
  const dir = await mkdtemp(join(tmpdir(), "canopy-edit-index-"));
  try {
    const index = join(dir, "index");
    // A copy of the real index keeps git's stat cache, so `add` hashes only changed files; the
    // worktree's own index (what the node staged) is left alone.
    await copyFile(indexPath.stdout.trim(), index).catch(() => undefined);
    const env = { GIT_INDEX_FILE: index };
    const added = await runGit({ cwd: worktree, args: ["add", "--all"], env, context });
    if (added.kind !== "ok") return undefined;
    const tree = await runGit({ cwd: worktree, args: ["write-tree"], env, context });
    if (tree.kind !== "ok") return undefined;
    const commit = await runGit({
      cwd: worktree,
      args: ["commit-tree", tree.stdout.trim(), "-p", head, "-m", "canopy: discuss edit snapshot"],
      env: identityEnv(DEFAULT_MERGE_IDENTITY),
      context,
    });
    const sha = commit.kind === "ok" ? commit.stdout.trim() : "";
    return isCommitSha(sha) ? sha : undefined;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
