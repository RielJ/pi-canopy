/**
 * Worktrees, cleanup, Close, Reopen and graft wired together (CP6c), and their routes:
 * `POST /threads/:id/close-tree`, `POST /threads/:id/reopen-tree`, `POST /roots/:id/merge-feature`,
 * `POST /roots/:id/cleanup`.
 *
 * `createTreeLifecycle` is the wiring; the trees feature calls it from its `routes` hook so
 * `POST /roots` can put a head that edits into its worktree (`lifecycle.worktrees`).
 */
import type { ThreadId, TreeId, Ts } from "@pi-canopy/shared/keys";
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import type { WorktreeSetup } from "@pi-canopy/shared/project-setup/project-setup";
import type { Logger } from "pino";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { Store } from "@/features/store/store";
import { createFeatureCleanup, type FeatureCleanup } from "../graft/feature-cleanup";
import { createReadFeatureMerge, type ReadFeatureMerge } from "../graft/feature-merge-state";
import { createGraft, type Graft } from "../graft/graft";
import { createGraftRecords } from "../graft/graft-records";
import type { ThreadRecords } from "../records/thread-records";
import { createWorktreeCleanup, type WorktreeCleanup } from "../worktrees/cleanup";
import {
  projectScratchOf,
  removeProjectScratch,
  removeTreeShared,
  treeShared,
} from "../worktrees/scratch-folder";
import { type FolderShells, type Shelved, shelveWorktrees } from "../worktrees/shelve-worktrees";
import { createWorktreeRecords } from "../worktrees/worktree-records";
import { createWorktrees, type Worktrees } from "../worktrees/worktrees";
import { createTreeCloseRecords } from "./close-records";
import { createTreeClose, type TreeClose } from "./tree-close";

export type TreeLifecycle = {
  readonly worktrees: Worktrees;
  readonly cleanup: WorktreeCleanup;
  readonly close: TreeClose;
  readonly graft: Graft;
  readonly cleanUpFeature: FeatureCleanup;
  readonly featureMerge: ReadFeatureMerge;
  /**
   * When canopy merged the tree's feature, or the user last answered the Clean up offer after that.
   * Also once the tree is closed; undefined when it is not merged.
   */
  mergedAt(treeId: TreeId): Ts | undefined;
  /**
   * Commits what is uncommitted in the nodes' worktrees and removes the folders, also those kept
   * for a person's edits. The branches stay. With a head go its temporary files in the project
   * folder and its tree's shared files: once the records are deleted, cleanup no longer finds them.
   */
  shelve(threadIds: readonly ThreadId[]): Promise<Shelved>;
  /** Starts cleanup on record changes and runs the startup sweep (CL-5). Resolves after it. */
  start(): Promise<void>;
  stop(): void;
};

export function createTreeLifecycle({
  store,
  records,
  registry,
  dataDir,
  worktreeSetupOf,
  shells,
  onMerged,
  log,
  now = Date.now,
  retryMs,
}: {
  store: Store;
  /**
   * The server's one `ThreadRecords`: cleanup listens to its `onChange`, which only sees writes
   * made through the same instance.
   */
  records: ThreadRecords;
  registry: HarnessRegistry;
  /** Worktrees go under `<dataDir>/worktrees` and `<dataDir>/scratch`. */
  dataDir: string;
  /** How the project at `repoPath` gets a new worktree ready. */
  worktreeSetupOf?: ((repoPath: string) => WorktreeSetup | undefined) | undefined;
  shells?: FolderShells | undefined;
  /** The tree's feature is in base. */
  onMerged?: ((treeId: TreeId) => void) | undefined;
  log: Logger;
  now?: () => number;
  /** How often a worktree waiting on a running node is checked again. */
  retryMs?: number;
}): TreeLifecycle {
  const worktreeRecords = createWorktreeRecords({ store });
  const worktrees = createWorktrees({
    records,
    worktrees: worktreeRecords,
    dataDir,
    setupOf: worktreeSetupOf,
    now,
    log,
  });
  const cleanup = createWorktreeCleanup({
    records,
    worktrees: worktreeRecords,
    registry,
    shells,
    log,
    now,
    ...(retryMs === undefined ? {} : { retryMs }),
  });
  const close = createTreeClose({
    records,
    worktrees: worktreeRecords,
    closes: createTreeCloseRecords({ store }),
    registry,
    shells,
    log,
    now,
  });
  const grafts = createGraftRecords({ store });
  const graft = createGraft({
    records,
    worktrees: worktreeRecords,
    grafts,
    log,
    now,
    onMerged,
    onLanded: (threadId) => {
      cleanup.settle(threadId).catch((err: unknown) => {
        log.warn({ err, threadId }, "cleanup after a merge failed");
      });
    },
  });
  return {
    worktrees,
    cleanup,
    close,
    graft,
    cleanUpFeature: createFeatureCleanup({
      records,
      worktrees: worktreeRecords,
      grafts,
      registry,
      graft,
      cleanup,
      shells,
      log,
      now,
    }),
    featureMerge: createReadFeatureMerge({ worktrees: worktreeRecords, grafts }),
    mergedAt(treeId) {
      const graft = grafts.get(treeId);
      return graft?.state === "merged" ? graft.updatedAt : undefined;
    },
    async shelve(threadIds) {
      for (const threadId of threadIds) {
        const place = projectScratchOf(records, threadId);
        if (place === undefined) continue;
        try {
          await removeProjectScratch(place);
          // Only a head has a place, and it has its tree's id.
          await removeTreeShared(treeShared(place.checkout, threadId));
        } catch (err) {
          log.warn({ err, threadId }, "removing a head's files in the project folder failed");
        }
      }
      return shelveWorktrees(
        { records, worktrees: worktreeRecords, shells, now },
        threadIds.flatMap((threadId) =>
          worktreeRecords
            .list({ threadId, all: true })
            .filter(({ removedAt }) => removedAt === null),
        ),
      );
    },
    async start() {
      cleanup.start();
      const outcomes = await cleanup.sweep();
      const removed = outcomes.filter((outcome) => outcome.outcome === "removed").length;
      log.info({ checked: outcomes.length, removed }, "worktree sweep done");
    },
    stop: () => cleanup.stop(),
  };
}

const notFound = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 404, code: "not_found", message });

const conflict = (message: string, files?: readonly string[]): ApiRouteError =>
  new ApiRouteError({
    status: 409,
    code: "conflict",
    message,
    ...(files === undefined ? {} : { details: { files: [...files] } }),
  });

const treeBusy = ({
  message,
  liveThreads,
}: {
  readonly message: string;
  readonly liveThreads: LiveThreadRef[];
}): ApiRouteError => new ApiRouteError({ status: 409, code: "tree_busy", message, liveThreads });

export function registerLifecycleRoutes({
  api,
  lifecycle,
}: {
  api: Hono<ApiEnv>;
  lifecycle: TreeLifecycle;
}): void {
  registerRoute<typeof contractRoutes.closeTree, ApiEnv>(
    api,
    contractRoutes.closeTree,
    async ({ params, body }) => {
      const result = await lifecycle.close.close({
        threadId: params.id,
        requestId: body.requestId,
        outcome: body.outcome,
        reason: body.reason,
        force: body.force,
      });
      switch (result.kind) {
        case "closed":
          return {
            rootId: result.rootId,
            closed: result.closed,
            wipCommits: [...result.wipCommits],
            worktreeFailures: [...result.worktreeFailures],
          };
        case "busy":
          throw treeBusy(result);
        case "not_found":
          throw notFound(result.message);
        case "conflict":
          throw conflict(result.message);
      }
    },
  );
  registerRoute<typeof contractRoutes.reopenTree, ApiEnv>(
    api,
    contractRoutes.reopenTree,
    async ({ params, body }) => {
      const result = await lifecycle.close.reopen({
        threadId: params.id,
        requestId: body.requestId,
      });
      switch (result.kind) {
        case "reopened":
          return { rootId: result.rootId };
        case "not_found":
          throw notFound(result.message);
        case "conflict":
          throw conflict(result.message);
      }
    },
  );
  registerRoute<typeof contractRoutes.mergeFeature, ApiEnv>(
    api,
    contractRoutes.mergeFeature,
    async ({ params }) => {
      const result = await lifecycle.graft.mergeFeature(params.id);
      if (!("kind" in result)) return result;
      switch (result.kind) {
        case "not_found":
          throw notFound(result.message);
        case "refused":
          throw conflict(result.message, result.files);
        case "failed":
          throw new ApiRouteError({ status: 500, code: "internal", message: result.message });
      }
    },
  );
  registerRoute<typeof contractRoutes.cleanupFeature, ApiEnv>(
    api,
    contractRoutes.cleanupFeature,
    async ({ params, body }) => {
      const result = await lifecycle.cleanUpFeature({
        treeId: params.id,
        keep: body.keep === true,
      });
      if (!("kind" in result)) return result;
      switch (result.kind) {
        case "not_found":
          throw notFound(result.message);
        case "conflict":
          throw conflict(result.message);
        case "busy":
          throw treeBusy(result);
      }
    },
  );
}
