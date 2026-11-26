/**
 * Feature roots: integrate Done nodes, merge into base, clean up (loop factory FR-M2 to FR-M5).
 *
 * - FR-M2: {@link FeatureMerge.start} subscribes to the projection. A build node of a feature root
 *   ({@link isFeatureRoot}) that reads `done` is merged `--no-ff` into the feature branch in the
 *   integration worktree ({@link integrationPath}). Merges of one root run one at a time. A
 *   conflict leaves that worktree mid-merge, appends the `merge_conflict` notice once, and
 *   {@link FeatureMerge.wrapRuntime} reports `needsYou: "merge_conflict"` for the node until
 *   {@link FeatureMerge.resolveIntegration} ("I resolved it") commits the resolution.
 * - F11: open conflicts are kept in memory only. The open merge in the integration worktree is the
 *   durable record: after a restart, `start` rescans every Done node, `integrateNode` finds the
 *   same `MERGE_HEAD` (`fresh: false`), and the conflict is back with no second notice.
 * - FR-M3: {@link FeatureMerge.mergeFeature} records `mergeState` (and `mergeConflictFiles`) and
 *   offers Clean up after a merge.
 * - FR-M4: {@link FeatureMerge.cleanupFeature}; `keep: true` only hides the offer.
 * Nothing here pushes.
 */
import { join } from "node:path";
import type { CanopyNoticeData } from "@pi-canopy/shared/threads/transcript-entries";
import {
  type CleanupFeatureResult,
  featureMergeBlocker,
  type MergeFeatureResult,
} from "@pi-canopy/shared/feature-roots/feature-root";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { isHeadLed } from "@pi-canopy/shared/threads/thread-fields";
import type { Logger } from "pino";
import type { ThreadRuntime } from "@/features/threads/lifecycle/derive-status";
import type { ProjectedThread, ThreadProjection } from "@/features/threads/views/projection";
import { featureProgress } from "@/features/threads/views/views";
import { isFeatureRoot } from "../is-feature-root";
import {
  cleanupFeature,
  featureInBase,
  finishIntegration,
  type Git,
  integrateNode,
  integrationPath,
  mergeIntoBase,
  type StepFailure,
} from "./feature-git";

export type FeatureMergeProjection = Pick<
  ThreadProjection,
  "ready" | "thread" | "threads" | "status" | "subscribe" | "runtimeChanged"
>;

export type FeatureMergeOptions = {
  readonly projection: FeatureMergeProjection;
  readonly dataDir: string;
  /** Changes fields of the `canopy.threads` row in one commit. See {@link harnessThreadWriter}. */
  readonly updateThread: (threadId: string, patch: (row: ThreadDoc) => void) => Promise<void>;
  /** Appends the `canopy.notice` `merge_conflict` entry to a node's transcript. */
  readonly notice?: (threadId: string, data: CanopyNoticeData) => Promise<void>;
  readonly git?: Git;
  readonly log?: Pick<Logger, "warn">;
};

/** A refusal or failure: the route answers 409 (refused) or 500, the tool fails with `message`. */
export type FeatureMergeFailure =
  | { readonly kind: "not_found"; readonly message: string }
  | StepFailure;

export type IntegrationConflict = { readonly path: string; readonly files: readonly string[] };

export type FeatureMerge = {
  /** Subscribes to the projection and integrates every Done node already there. */
  start(): Promise<void>;
  stop(): void;
  /** Resolves once every queued integration has finished (tests, shutdown). */
  idle(): Promise<void>;
  /** Wraps the runs feature's runtime source: a node with an open integration conflict needs you. */
  wrapRuntime(source: (threadId: string) => ThreadRuntime): (threadId: string) => ThreadRuntime;
  integrationConflict(nodeId: string): IntegrationConflict | undefined;
  /** "I resolved it" against the integration worktree. */
  resolveIntegration(nodeId: string): Promise<{ readonly sha: string } | FeatureMergeFailure>;
  /**
   * Merge into base, from the user's click or the HEAD's `merge_feature`. Refused until every
   * node of the feature is completed and none needs the user (`featureMergeBlocker`).
   */
  mergeFeature(rootId: string): Promise<MergeFeatureResult | FeatureMergeFailure>;
  /**
   * FR-L4: the HEAD of a HEAD-led feature marks it done with its summary. Nothing merges. A second
   * call replaces the summary.
   */
  markDone(rootId: string, summary: string): Promise<{ readonly ok: true } | FeatureMergeFailure>;
  /**
   * FR-L4 send back: a user message to the HEAD clears a done mark made before `markedBefore` (when
   * the message arrived). A mark from the turn that message started stays. No-op when not done.
   */
  clearDone(rootId: string, markedBefore: number): Promise<void>;
  cleanupFeature(
    rootId: string,
    options?: { readonly keep?: boolean },
  ): Promise<CleanupFeatureResult | FeatureMergeFailure>;
};

type FeatureRoot = {
  readonly id: string;
  readonly doc: ThreadDoc;
  readonly repoPath: string;
  /** Where Merge into base goes; undefined when no branch other than the feature's is known. */
  readonly baseBranch: string | undefined;
  readonly featureBranch: string;
};

const UNKNOWN_BASE =
  "This feature doesn't know which branch to merge into: its base is its own feature branch. " +
  "Merge it by hand with `git merge --no-ff <feature branch>` on your base branch.";

function slugOf(featureBranch: string): string {
  return featureBranch.replace(/^canopy\/feat-/, "").replace(/[^A-Za-z0-9._-]/g, "-");
}

export function createFeatureMerge(options: FeatureMergeOptions): FeatureMerge {
  const { projection, dataDir } = options;
  const conflicts = new Map<string, IntegrationConflict>();
  const integrated = new Set<string>();
  const queues = new Map<string, Promise<void>>();
  let unsubscribe: (() => void) | undefined;

  function featureRoot(rootId: string): FeatureRoot | undefined {
    const thread = projection.thread(rootId);
    const doc = thread?.doc;
    if (doc === undefined || doc.deletedAt !== undefined || !isFeatureRoot(doc)) return undefined;
    if (doc.repo === undefined) return undefined;
    return {
      id: rootId,
      doc,
      repoPath: doc.repo.path,
      baseBranch: baseOf(doc, doc.featureBranch),
      featureBranch: doc.featureBranch,
    };
  }

  /**
   * `featureBase`, else (roots from before it) the base of the driver's Improve root, which is what
   * launch cut the feature branch from, else `repo.baseBranch`. Launch sets that to the feature
   * branch so nodes fork from it, and a feature never merges into itself.
   */
  function baseOf(doc: ThreadDoc, featureBranch: string): string | undefined {
    const driver = doc.featureOf === undefined ? undefined : projection.thread(doc.featureOf);
    const improve = driver === undefined ? undefined : projection.thread(driver.doc.rootId);
    const base = doc.featureBase ?? improve?.doc.repo?.baseBranch ?? doc.repo?.baseBranch;
    return base === featureBranch ? undefined : base;
  }

  /**
   * Roots merged before `featureBase` merged into their own feature branch and were marked merged.
   * Clear the mark when base doesn't contain the branch, so Merge into base shows again.
   */
  async function repairMergedMark(root: FeatureRoot): Promise<void> {
    if (root.doc.mergeState !== "merged" || root.doc.cleanup === "done") return;
    const merged =
      root.baseBranch === undefined
        ? { kind: "not_in_base" as const }
        : await featureInBase({
            repoPath: root.repoPath,
            baseBranch: root.baseBranch,
            featureBranch: root.featureBranch,
            ...(options.git === undefined ? {} : { git: options.git }),
          });
    if ("message" in merged || merged.kind !== "not_in_base") return;
    options.log?.warn({ rootId: root.id }, "feature marked merged but not in base; mark cleared");
    await options.updateThread(root.id, (row) => {
      delete row.mergeState;
      delete row.cleanup;
    });
  }

  const pathOf = (root: FeatureRoot) =>
    integrationPath({ dataDir, rootId: root.id, featureBranch: root.featureBranch });

  function nodesOf(root: FeatureRoot): ProjectedThread[] {
    return projection
      .threads()
      .filter((t) => t.id !== root.id && t.doc.rootId === root.id && t.doc.build !== undefined);
  }

  function serial(rootId: string, step: () => Promise<void>): Promise<void> {
    const next = (queues.get(rootId) ?? Promise.resolve()).then(step, step);
    queues.set(rootId, next);
    return next;
  }

  function consider(threadId: string): void {
    if (integrated.has(threadId)) return;
    const thread = projection.thread(threadId);
    const build = thread?.doc.build;
    if (thread === undefined || build === undefined || thread.doc.deletedAt !== undefined) return;
    if (projection.status(threadId)?.kind !== "done") return;
    const root = featureRoot(thread.doc.rootId);
    if (root === undefined) return;
    integrated.add(threadId);
    void serial(root.id, async () => {
      try {
        await integrate(root, threadId, build.branch);
      } catch (error) {
        integrated.delete(threadId);
        options.log?.warn({ threadId, error }, "feature integration failed");
      }
    });
  }

  async function integrate(root: FeatureRoot, nodeId: string, nodeBranch: string): Promise<void> {
    const result = await integrateNode({
      repoPath: root.repoPath,
      featureBranch: root.featureBranch,
      nodeBranch,
      path: pathOf(root),
      ...(options.git === undefined ? {} : { git: options.git }),
    });
    switch (result.kind) {
      case "merged":
      case "already_merged":
        if (conflicts.delete(nodeId)) projection.runtimeChanged(nodeId);
        return;
      case "conflict": {
        conflicts.set(nodeId, { path: result.path, files: result.files });
        // Only the merge that made the conflict notices it; a rescan of an open merge does not.
        if (result.fresh) {
          await options.notice?.(nodeId, {
            cause: "merge_conflict",
            text:
              `Merging ${nodeBranch} into ${root.featureBranch} conflicts in ` +
              `${result.files.join(", ")}. Resolve it in ${result.path}.`,
            dependency: nodeBranch,
            branch: root.featureBranch,
            files: [...result.files],
          });
        }
        projection.runtimeChanged(nodeId);
        return;
      }
      case "refused":
      case "failed":
      case "timeout":
        // Not integrated: the next projection change of the node tries again.
        integrated.delete(nodeId);
        options.log?.warn({ nodeId, message: result.message }, "feature integration stopped");
        return;
    }
  }

  return {
    async start() {
      await projection.ready();
      unsubscribe = projection.subscribe((change) => {
        if (change.kind === "upsert") consider(change.threadId);
      });
      for (const thread of projection.threads()) {
        const root = featureRoot(thread.id);
        if (root !== undefined) void serial(root.id, () => repairMergedMark(root));
        consider(thread.id);
      }
    },
    stop() {
      unsubscribe?.();
      unsubscribe = undefined;
    },
    async idle() {
      let size = -1;
      while (size !== queues.size) {
        size = queues.size;
        await Promise.all(queues.values());
      }
    },
    wrapRuntime(source) {
      return (threadId) => {
        const runtime = source(threadId);
        // A finished turn (`text` Needs-you mode) must not hide the conflict: it is the action.
        const free = runtime.needsYou === null || runtime.needsYou === "turn_finished";
        if (!conflicts.has(threadId) || !free) return runtime;
        return { ...runtime, needsYou: "merge_conflict" };
      };
    },
    integrationConflict: (nodeId) => conflicts.get(nodeId),
    async resolveIntegration(nodeId) {
      const conflict = conflicts.get(nodeId);
      if (conflict === undefined)
        return { kind: "not_found", message: "This node has no open integration conflict." };
      const result = await finishIntegration({
        path: conflict.path,
        ...(options.git === undefined ? {} : { git: options.git }),
      });
      if (result.kind !== "merged") return result;
      conflicts.delete(nodeId);
      projection.runtimeChanged(nodeId);
      return { sha: result.sha };
    },
    async mergeFeature(rootId) {
      await projection.ready();
      const root = featureRoot(rootId);
      if (root === undefined) return { kind: "not_found", message: "Not a feature root." };
      const blocker = featureMergeBlocker(featureProgress(projection, rootId));
      if (blocker !== undefined) return { kind: "refused", message: blocker };
      if (root.baseBranch === undefined) return { kind: "refused", message: UNKNOWN_BASE };
      const result = await mergeIntoBase({
        repoPath: root.repoPath,
        baseBranch: root.baseBranch,
        featureBranch: root.featureBranch,
        tempPath: join(dataDir, "worktrees", rootId, `feat-${slugOf(root.featureBranch)}-merge`),
        ...(options.git === undefined ? {} : { git: options.git }),
      });
      switch (result.kind) {
        case "merged":
        case "already_merged":
          if (root.doc.mergeState !== "merged" || root.doc.mergeConflictFiles !== undefined)
            await options.updateThread(rootId, (row) => {
              row.mergeState = "merged";
              delete row.mergeConflictFiles;
              row.cleanup ??= "offered";
            });
          return result.kind === "merged"
            ? { result: "merged", sha: result.sha }
            : { result: "already_merged" };
        case "conflict":
          await options.updateThread(rootId, (row) => {
            row.mergeState = "conflict";
            row.mergeConflictFiles = [...result.files];
          });
          return { result: "conflict", files: [...result.files] };
        default:
          return result;
      }
    },
    async markDone(rootId, summary) {
      await projection.ready();
      const root = featureRoot(rootId);
      if (root === undefined || !isHeadLed(root.doc))
        return { kind: "not_found", message: "Not the HEAD of a HEAD-led feature." };
      if (root.doc.mergeState === "merged")
        return { kind: "refused", message: "The feature is already merged into base." };
      if (root.doc.featureDone?.summary !== summary)
        await options.updateThread(rootId, (row) => {
          row.featureDone = { summary, at: Date.now() };
        });
      return { ok: true };
    },
    async clearDone(rootId, markedBefore) {
      await projection.ready();
      const done = featureRoot(rootId)?.doc.featureDone;
      if (done === undefined || done.at > markedBefore) return;
      await options.updateThread(rootId, (row) => {
        if (row.featureDone !== undefined && row.featureDone.at <= markedBefore)
          delete row.featureDone;
      });
    },
    async cleanupFeature(rootId, { keep = false } = {}) {
      await projection.ready();
      const root = featureRoot(rootId);
      if (root === undefined) return { kind: "not_found", message: "Not a feature root." };
      if (keep) {
        if (root.doc.cleanup !== "kept")
          await options.updateThread(rootId, (row) => {
            row.cleanup = "kept";
          });
        return { cleanup: "kept", removedWorktrees: [], deletedBranches: [], unmergedBranches: [] };
      }
      if (root.doc.mergeState !== "merged")
        return {
          kind: "refused",
          message: "Merge the feature into base before cleaning up.",
        };
      if (root.baseBranch === undefined) return { kind: "refused", message: UNKNOWN_BASE };
      const nodes = nodesOf(root);
      const result = await cleanupFeature({
        repoPath: root.repoPath,
        baseBranch: root.baseBranch,
        worktreePaths: [...nodes.map((n) => n.doc.build?.worktree ?? ""), pathOf(root)].filter(
          (path) => path !== "",
        ),
        branches: [root.featureBranch, ...nodes.map((n) => n.doc.build?.branch ?? "")],
        tempPath: join(dataDir, "worktrees", rootId, `feat-${slugOf(root.featureBranch)}-cleanup`),
        ...(options.git === undefined ? {} : { git: options.git }),
      });
      if ("kind" in result) return result;
      if (root.doc.cleanup !== "done")
        await options.updateThread(rootId, (row) => {
          row.cleanup = "done";
        });
      return {
        cleanup: "done",
        removedWorktrees: [...result.removedWorktrees],
        deletedBranches: [...result.deletedBranches],
        unmergedBranches: [...result.unmergedBranches],
      };
    },
  };
}
