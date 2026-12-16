/**
 * Merge into base and Clean up for pi feature trees (option1-rewrite.md slice 39), with the same git
 * steps as thread trees (`feature-roots/merge/squash-merge.ts`, `feature-git.ts`).
 *
 * - Merge squashes the HEAD's feature branch into the branch the tree was launched from
 *   (`PiNodeGit.mergeInto`) as one commit named after the tree. It waits until every child is done
 *   and none needs you (`featureMergeBlocker`). The squash record is stored before base moves, so
 *   a restart between the two still knows which branches Clean up may delete.
 * - Clean up removes the children's worktrees and deletes the tree's branches once base holds the
 *   squash. Keep only hides the offer.
 *
 * The tree's merge state is one doc per tree (`PiFeatureDocs`), read by the roots list.
 */
import { join } from "node:path";
import { z } from "zod";
import {
  type CleanupFeatureResult,
  featureMergeBlocker,
  type MergeFeatureResult,
} from "@pi-canopy/shared/feature-roots/feature-root";
import type { DriverProgress } from "@pi-canopy/shared/api/views";
import {
  FeatureCleanupStateSchema,
  FeatureMergeStateSchema,
} from "@pi-canopy/shared/threads/thread-doc";
import { type DocKey, docKind, type TreeStore } from "@/features/engine/ports/tree-store";
import { cleanupFeature, type Git } from "@/features/feature-roots/merge/feature-git";
import type { FeatureMergeFailure } from "@/features/feature-roots/merge/feature-merge";
import {
  commitInBase,
  deleteSquashedBranches,
  squashIntoBase,
} from "@/features/feature-roots/merge/squash-merge";
import { type PiChild, PiChildDocs } from "../children/children";
import type { TreeRows } from "../tree-rows";
import { gitKey, type PiNodeGit, PiGitDocs } from "../worktrees/node-git";

export const PiFeatureSchema = z.strictObject({
  mergeState: FeatureMergeStateSchema,
  /** `mergeState: conflict` only. */
  conflictFiles: z.array(z.string()).optional(),
  /** The squash commit and each branch's sha before it, for Clean up. */
  squash: z
    .strictObject({ commit: z.string().min(1), branches: z.record(z.string(), z.string()) })
    .optional(),
  cleanup: FeatureCleanupStateSchema.optional(),
});
export type PiFeature = z.infer<typeof PiFeatureSchema>;

/** One per tree, keyed by its root id. */
export const PiFeatureDocs = docKind("pi.feature", PiFeatureSchema);

export function featureKey(rootId: string): DocKey {
  return { scope: rootId, key: "feature" };
}

/** The thread trees' failures, so the routes answer both the same way. */
export type GraftFailure = FeatureMergeFailure;

export interface PiGraft {
  /** Whether `rootId` is the HEAD of a pi tree. */
  owns(rootId: string): boolean;
  mergeFeature(rootId: string): Promise<MergeFeatureResult | GraftFailure>;
  cleanupFeature(
    rootId: string,
    options?: { readonly keep?: boolean },
  ): Promise<CleanupFeatureResult | GraftFailure>;
}

/**
 * A pi tree's progress from its children's docs: done and dropped by state, needs-you from the
 * cards. A HEAD is no child, so it never counts.
 */
export function piFeatureProgress(
  children: readonly { readonly key: string; readonly value: PiChild }[],
  needsYou: (nodeId: string) => boolean,
): DriverProgress {
  let done = 0;
  let total = 0;
  let waiting = 0;
  let dropped = 0;
  for (const { key, value } of children) {
    if (value.state === "dropped") {
      dropped += 1;
      continue;
    }
    total += 1;
    if (value.state === "done") done += 1;
    if (needsYou(key)) waiting += 1;
  }
  return { done, total, needsYou: waiting, ...(dropped > 0 ? { dropped } : {}) };
}

const UNKNOWN_BASE =
  "This tree doesn't know which branch to merge into. Merge its feature branch by hand.";

export function createPiGraft(options: {
  readonly rows: Pick<TreeRows, "node" | "tree">;
  readonly store: TreeStore;
  readonly needsYou: (nodeId: string) => boolean;
  readonly dataDir: string;
  readonly git?: Git;
}): PiGraft {
  const { rows, store } = options;
  const git = options.git === undefined ? {} : { git: options.git };
  /** Merges of one tree run one at a time. */
  const queues = new Map<string, Promise<unknown>>();

  function serial<T>(rootId: string, step: () => Promise<T>): Promise<T> {
    const next = (queues.get(rootId) ?? Promise.resolve()).then(step, step);
    queues.set(
      rootId,
      next.catch(() => undefined),
    );
    return next;
  }

  function isHead(rootId: string): boolean {
    const node = rows.node(rootId);
    return node?.parentId === undefined && node?.nodeNo === 1;
  }

  async function featureOf(
    rootId: string,
  ): Promise<
    | { readonly git: PiNodeGit & { readonly mergeInto: string }; readonly doc: PiFeature }
    | GraftFailure
  > {
    if (!isHead(rootId)) return { kind: "not_found", message: "Not a pi tree's HEAD." };
    const head = await store.read(PiGitDocs, gitKey(rootId, rootId));
    if (head === undefined) return { kind: "not_found", message: "This tree has no git branch." };
    const { mergeInto } = head;
    if (mergeInto === undefined) return { kind: "refused", message: UNKNOWN_BASE };
    const doc = (await store.read(PiFeatureDocs, featureKey(rootId))) ?? { mergeState: "none" };
    return { git: { ...head, mergeInto }, doc };
  }

  function write(rootId: string, doc: PiFeature): Promise<void> {
    return store.transact((tx) => tx.put(PiFeatureDocs, featureKey(rootId), doc));
  }

  async function childGits(rootId: string): Promise<PiNodeGit[]> {
    const children = await store.list(PiChildDocs, rootId);
    const gits = await Promise.all(
      children.map(({ key }) => store.read(PiGitDocs, gitKey(rootId, key))),
    );
    return gits.filter((each): each is PiNodeGit => each?.worktree !== undefined);
  }

  async function merge(rootId: string): Promise<MergeFeatureResult | GraftFailure> {
    const found = await featureOf(rootId);
    if ("kind" in found) return found;
    const { git: head, doc } = found;
    const blocker = featureMergeBlocker(
      piFeatureProgress(await store.list(PiChildDocs, rootId), options.needsYou),
    );
    if (blocker !== undefined) return { kind: "refused", message: blocker };
    const markMerged = (squash: PiFeature["squash"]) =>
      write(rootId, {
        mergeState: "merged",
        cleanup: doc.cleanup ?? "offered",
        ...(squash === undefined ? {} : { squash }),
      });
    if (
      doc.squash !== undefined &&
      (await commitInBase({
        repoPath: head.repoPath,
        baseBranch: head.mergeInto,
        commit: doc.squash.commit,
        ...git,
      }))
    ) {
      if (doc.mergeState !== "merged") await markMerged(doc.squash);
      return { result: "already_merged" };
    }
    const result = await squashIntoBase({
      repoPath: head.repoPath,
      baseBranch: head.mergeInto,
      featureBranch: head.branch,
      branches: (await childGits(rootId)).map((each) => each.branch),
      message: rows.tree(rows.node(rootId)?.treeId ?? -1)?.title ?? "Feature",
      ...git,
      beforeMove: (pending) =>
        write(rootId, {
          ...doc,
          squash: { commit: pending.commit, branches: { ...pending.branches } },
        }),
    });
    switch (result.kind) {
      case "squashed":
        await markMerged({ commit: result.commit, branches: { ...result.branches } });
        return { result: "merged", sha: result.commit };
      case "already_merged":
        await markMerged(doc.squash);
        return { result: "already_merged" };
      case "conflict":
        await write(rootId, { mergeState: "conflict", conflictFiles: [...result.files] });
        return { result: "conflict", files: [...result.files] };
      default:
        return result;
    }
  }

  async function cleanup(
    rootId: string,
    keep: boolean,
  ): Promise<CleanupFeatureResult | GraftFailure> {
    const found = await featureOf(rootId);
    if ("kind" in found) return found;
    const { git: head, doc } = found;
    if (keep) {
      if (doc.cleanup !== "kept") await write(rootId, { ...doc, cleanup: "kept" });
      return { cleanup: "kept", removedWorktrees: [], deletedBranches: [], unmergedBranches: [] };
    }
    if (doc.mergeState !== "merged")
      return { kind: "refused", message: "Merge the feature into base before cleaning up." };
    const children = await childGits(rootId);
    const result = await cleanupFeature({
      repoPath: head.repoPath,
      baseBranch: head.mergeInto,
      worktreePaths: children.flatMap((each) =>
        each.worktree === undefined ? [] : [each.worktree.path],
      ),
      branches: [head.branch, ...children.map((each) => each.branch)],
      tempPath: join(options.dataDir, "worktrees", rootId, "cleanup"),
      ...git,
    });
    if ("kind" in result) return result;
    let deletedBranches = [...result.deletedBranches];
    let unmergedBranches = [...result.unmergedBranches];
    if (doc.squash !== undefined) {
      const squashed = await deleteSquashedBranches({
        repoPath: head.repoPath,
        baseBranch: head.mergeInto,
        squash: doc.squash,
        ...git,
      });
      if ("kind" in squashed) return squashed;
      deletedBranches = [...deletedBranches, ...squashed.deleted];
      unmergedBranches = unmergedBranches.filter((branch) => !squashed.deleted.includes(branch));
    }
    if (doc.cleanup !== "done") await write(rootId, { ...doc, cleanup: "done" });
    return {
      cleanup: "done",
      removedWorktrees: [...result.removedWorktrees],
      deletedBranches,
      unmergedBranches,
    };
  }

  return {
    owns: isHead,
    mergeFeature: (rootId) => serial(rootId, () => merge(rootId)),
    cleanupFeature: (rootId, { keep = false } = {}) => serial(rootId, () => cleanup(rootId, keep)),
  };
}
