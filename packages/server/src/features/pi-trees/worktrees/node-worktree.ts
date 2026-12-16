/**
 * Gives a pi child the folder it works in before its first session opens (option1-rewrite.md
 * slice 35). A child is added without one; the node runtime calls {@link prepareNodeFolder} first.
 *
 * - A build child (`feature_build`, `plain_build`) gets its own worktree on its own branch, cut
 *   from the branch of its nearest ancestor with git (a build parent, or the HEAD's feature
 *   branch past a sub-head), with the branches of the siblings it depends on merged in
 *   (`ensureWorktree`, the same code Durable build threads use). It is recorded as the node's
 *   `pi.git` doc, which the guard policy reads.
 * - A Discuss child (sub-head, helper, plain discuss) works in its parent's folder; its policy
 *   only reads.
 * - In a tree without git (no `pi.git` up the line) every child works in its parent's folder.
 *
 * `ensureWorktree` is idempotent, so a crash between it and the writes after it is safe: the next
 * open runs it again and finds the worktree. A merge conflict or a git failure throws; the outbox
 * keeps the message and retries it.
 */
import { existsSync } from "node:fs";
import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import type { TreeStore } from "@/features/engine/ports/tree-store";
import { buildLocation } from "@/features/build/naming";
import {
  ensureWorktree,
  type EnsureWorktreeInput,
  type EnsureWorktreeResult,
} from "@/features/build/worktrees";
import { childKey, PiChildDocs } from "../children/children";
import type { NodeRow, TreeRows } from "../tree-rows";
import { gitKey, PiGitDocs, type PiNodeGit } from "./node-git";

/** Roles that commit: each gets its own worktree and branch. */
export const OWN_WORKTREE_ROLES: ReadonlySet<ThreadRole> = new Set([
  "feature_build",
  "plain_build",
]);

export interface PrepareNodeFolderInput {
  readonly row: NodeRow;
  readonly rows: Pick<TreeRows, "node" | "setCwd">;
  readonly store: TreeStore;
  /** The server's data folder; worktrees go under `<dataDir>/worktrees/<root id>/`. */
  readonly dataDir: string;
  readonly ensure?: (input: EnsureWorktreeInput) => Promise<EnsureWorktreeResult>;
}

/** The node's folder: its own when it has one, else set here. Throws when git fails. */
export async function prepareNodeFolder({
  row,
  rows,
  store,
  dataDir,
  ensure = ensureWorktree,
}: PrepareNodeFolderInput): Promise<string> {
  if (row.cwd !== undefined) {
    await restoreWorktree({ row, cwd: row.cwd, store, ensure });
    return row.cwd;
  }
  if (row.parentId === undefined) throw new Error(`root ${row.id} has no folder`);
  const parent = rows.node(row.parentId);
  if (parent?.cwd === undefined) {
    throw new Error(`node ${row.id}: its parent ${row.parentId} has no folder yet`);
  }
  const record = await store.node(row.id);
  if (record === undefined) throw new Error(`node ${row.id} is not in a tree`);
  const treeId = record.treeId;
  const parentGit = OWN_WORKTREE_ROLES.has(row.role)
    ? await nearestGit(store, treeId, row.parentId)
    : undefined;
  if (parentGit === undefined) {
    rows.setCwd(row.id, parent.cwd);
    return parent.cwd;
  }

  const path = await cutNodeWorktree({ row, treeId, from: parentGit, store, dataDir, ensure });
  rows.setCwd(row.id, path);
  return path;
}

/**
 * Cuts the node its own worktree on its own branch from `from`'s branch, with the branches of the
 * done siblings it depends on merged in, and records it as the node's `pi.git` doc. Idempotent:
 * a second call finds the worktree. Throws when git fails or a dependency conflicts.
 */
export async function cutNodeWorktree(input: {
  readonly row: Pick<NodeRow, "id" | "title">;
  readonly treeId: string;
  readonly from: PiNodeGit;
  readonly store: TreeStore;
  readonly dataDir: string;
  readonly ensure?: (input: EnsureWorktreeInput) => Promise<EnsureWorktreeResult>;
}): Promise<string> {
  const { row, treeId, from, store, dataDir, ensure = ensureWorktree } = input;
  const location = buildLocation({ dataDir, rootId: treeId, threadId: row.id, title: row.title });
  if (location.kind === "invalid") throw new Error(location.message);
  const child = await store.read(PiChildDocs, childKey(treeId, row.id));
  const dependencies: string[] = [];
  for (const dep of child?.dependsOn ?? []) {
    const depChild = await store.read(PiChildDocs, childKey(treeId, dep));
    if (depChild?.state !== "done") continue;
    const depGit = await store.read(PiGitDocs, gitKey(treeId, dep));
    if (depGit?.worktree !== undefined) dependencies.push(depGit.branch);
  }
  const result = await ensure({
    repoPath: from.repoPath,
    path: location.path,
    branch: location.branch,
    base: from.branch,
    dependencies,
  });
  if (result.kind === "failed") throw new Error(`worktree for ${row.id}: ${result.message}`);
  if (result.kind === "conflict") {
    throw new Error(
      `worktree for ${row.id}: merging ${result.dependency} conflicts in ${result.files.join(", ")}`,
    );
  }
  await store.transact((tx) =>
    tx.put(PiGitDocs, gitKey(treeId, row.id), {
      repoPath: from.repoPath,
      branch: result.branch,
      worktree: { path: result.path, base: from.branch, startSha: result.startSha },
    }),
  );
  return result.path;
}

/**
 * Close removed the node's worktree and kept its branch (`close/pi-tree-close.ts`). After Reopen
 * the worktree is added back on that branch, so the node resumes where it stopped.
 */
async function restoreWorktree(input: {
  readonly row: NodeRow;
  readonly cwd: string;
  readonly store: TreeStore;
  readonly ensure: (input: EnsureWorktreeInput) => Promise<EnsureWorktreeResult>;
}): Promise<void> {
  const { row, cwd, store, ensure } = input;
  if (existsSync(cwd)) return;
  const record = await store.node(row.id);
  if (record === undefined) return;
  const git = await store.read(PiGitDocs, gitKey(record.treeId, row.id));
  if (git?.worktree?.path !== cwd) return;
  const result = await ensure({
    repoPath: git.repoPath,
    path: cwd,
    branch: git.branch,
    base: git.worktree.base,
    dependencies: [],
  });
  if (result.kind !== "ready") {
    const why = result.kind === "failed" ? result.message : `conflict in ${result.dependency}`;
    throw new Error(`restoring the worktree of ${row.id}: ${why}`);
  }
}

/** The git of `nodeId` or of its nearest ancestor that has one. */
export async function nearestGit(
  store: TreeStore,
  treeId: string,
  nodeId: string,
): Promise<PiNodeGit | undefined> {
  const seen = new Set<string>();
  for (let id: string | undefined = nodeId; id !== undefined && !seen.has(id);) {
    seen.add(id);
    const git = await store.read(PiGitDocs, gitKey(treeId, id));
    if (git !== undefined) return git;
    id = (await store.node(id))?.parentId;
  }
  return undefined;
}
