/**
 * Graft: lands a tree's feature branch into the branch the tree started from (CP6c). The HEAD's
 * worktree branch is squashed into base as one commit named after the tree (`graft-git.ts`).
 *
 * - A conflict changes nothing; the answer names the files and the record says `conflict`.
 * - Base already holding the feature is `already_merged`, and so is a repeat after a merge. Work
 *   that reached the feature branch since then lands as one more commit.
 * - The squash record is stored before base moves, so a restart between the two still knows which
 *   branches a later cleanup may delete.
 * - A merge marks the edit worktrees of the tree whose branch the squash took as landed (CL-2) and
 *   tells `onLanded`, so cleanup can remove their folders.
 *
 * It refuses a closed tree, a tree with no feature branch, and a feature worktree with uncommitted
 * work (the squash would leave it out).
 */
import type { TreeId } from "@pi-canopy/shared/keys";
import type { MergeFeatureResult } from "@pi-canopy/shared/grow/grow";
import { stat } from "node:fs/promises";
import type { Logger } from "pino";
import type { ThreadRecords } from "../records/thread-records";
import { commitOf, uncommittedFiles } from "../worktrees/worktree-git";
import { featureWorktree, type WorktreeRecords } from "../worktrees/worktree-records";
import { commitInBase, squashIntoBase } from "./graft-git";
import type { GraftRecords } from "./graft-records";

export type GraftFailure = {
  readonly kind: "not_found" | "refused" | "failed";
  readonly message: string;
  /** Files in the way, when the refusal is about files. */
  readonly files?: readonly string[];
};

export interface Graft {
  mergeFeature(treeId: TreeId): Promise<MergeFeatureResult | GraftFailure>;
  /** Runs `work` while no merge of the tree runs. */
  between<T>(treeId: TreeId, work: () => Promise<T>): Promise<T>;
}

export function createGraft({
  records,
  worktrees,
  grafts,
  log,
  onLanded = () => undefined,
  onMerged = () => undefined,
  now = Date.now,
}: {
  records: ThreadRecords;
  worktrees: WorktreeRecords;
  grafts: GraftRecords;
  log: Logger;
  /** Called for each thread whose edits just landed. */
  onLanded?: (threadId: string) => void;
  /** Base holds the tree's feature. Called again for a repeat, so a missed call is made up. */
  onMerged?: (treeId: TreeId) => void;
  now?: () => number;
}): Graft {
  /** Merges of one tree run one at a time. */
  const chains = new Map<TreeId, Promise<unknown>>();
  function serial<T>(treeId: TreeId, step: () => Promise<T>): Promise<T> {
    const next = (chains.get(treeId) ?? Promise.resolve()).then(step, step);
    const tail = next.catch(() => undefined);
    chains.set(treeId, tail);
    void tail.then(() => {
      if (chains.get(treeId) === tail) chains.delete(treeId);
    });
    return next;
  }

  async function folderExists(path: string): Promise<boolean> {
    try {
      return (await stat(path)).isDirectory();
    } catch {
      return false;
    }
  }

  function markLanded(treeId: TreeId, branches: Readonly<Record<string, string>>): void {
    for (const record of worktrees.list({ treeId, all: true })) {
      if (record.branch === null || !(record.branch in branches)) continue;
      worktrees.markLanded({ threadId: record.threadId, at: now() });
      onLanded(record.threadId);
    }
  }

  async function merge(treeId: TreeId): Promise<MergeFeatureResult | GraftFailure> {
    const tree = records.getTree(treeId);
    if (tree === undefined) return { kind: "not_found", message: `No tree ${treeId}.` };
    if (tree.closed !== null) {
      return { kind: "refused", message: "This tree is closed. Reopen it to merge." };
    }
    const all = worktrees.list({ treeId, all: true });
    const feature = featureWorktree(worktrees, treeId);
    if (feature === undefined) {
      return { kind: "refused", message: "This tree has no feature branch to merge." };
    }
    const featureBranch = feature.branch;
    const baseBranch = tree.repo.baseBranch;
    const prior = grafts.get(treeId);

    const inBase =
      prior?.squash !== undefined &&
      (await commitInBase({
        repoPath: tree.repo.path,
        baseBranch,
        commit: prior.squash.commit,
      }))
        ? prior.squash
        : undefined;
    if (prior !== undefined && inBase !== undefined) {
      const tip = await commitOf(tree.repo.path, `refs/heads/${featureBranch}`);
      // No branch: Clean up deleted it after the merge.
      if (tip === undefined || tip === inBase.branches[featureBranch]) {
        grafts.save({ ...prior, state: "merged", conflictFiles: [], updatedAt: now() });
        markLanded(treeId, inBase.branches);
        return { result: "already_merged" };
      }
    }

    if (feature.removedAt === null && (await folderExists(feature.path))) {
      const dirty = await uncommittedFiles(feature.path);
      if (dirty.kind === "failed") return { kind: "failed", message: dirty.message };
      if (dirty.files.length > 0) {
        return {
          kind: "refused",
          message: "The feature worktree has uncommitted changes. Commit them first.",
          files: dirty.files,
        };
      }
    }

    const result = await squashIntoBase({
      repoPath: tree.repo.path,
      baseBranch,
      featureBranch,
      branches: all.flatMap((record) => (record.branch === null ? [] : [record.branch])),
      message: tree.title,
      prior: inBase,
      beforeMove: (squash) =>
        grafts.save({
          treeId,
          state: "pending",
          conflictFiles: [],
          squash,
          updatedAt: now(),
        }),
    });
    switch (result.kind) {
      case "squashed":
        grafts.save({
          treeId,
          state: "merged",
          conflictFiles: [],
          squash: { commit: result.commit, branches: result.branches },
          updatedAt: now(),
        });
        markLanded(treeId, result.branches);
        log.info({ treeId, commit: result.commit, baseBranch }, "feature merged into base");
        return { result: "merged", sha: result.commit };
      case "already_merged":
        grafts.save({
          treeId,
          state: "merged",
          conflictFiles: [],
          squash: result.squash,
          updatedAt: now(),
        });
        markLanded(treeId, result.squash.branches);
        return { result: "already_merged" };
      case "conflict":
        grafts.save({
          treeId,
          state: "conflict",
          conflictFiles: result.files,
          squash: prior?.squash,
          updatedAt: now(),
        });
        return { result: "conflict", files: [...result.files] };
      case "refused":
      case "failed":
        return result;
    }
  }

  return {
    mergeFeature: (treeId) =>
      serial(treeId, async () => {
        const result = await merge(treeId);
        if ("result" in result && result.result !== "conflict") onMerged(treeId);
        // Every open graph shows the new merge state, not only the one that asked.
        if ("result" in result) records.touch(treeId);
        return result;
      }),
    between: serial,
  };
}
