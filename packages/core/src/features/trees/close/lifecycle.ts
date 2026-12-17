/**
 * Worktrees, cleanup, Close, Reopen and graft wired together (CP6c), and their routes:
 * `POST /threads/:id/close-tree`, `POST /threads/:id/reopen-tree`, `POST /roots/:id/merge-feature`.
 *
 * `createTreeLifecycle` is the wiring; the trees feature calls it from its `routes` hook so
 * `POST /roots` can put a head that edits into its worktree (`lifecycle.worktrees`).
 * `createTreeLifecycleFeature` is the same wiring as a feature of its own, for a server that
 * starts the lifecycle apart from the trees feature.
 */
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import type { Logger } from "pino";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { Store } from "@/features/store/store";
import { createGraft, type Graft } from "../graft/graft";
import { createGraftRecords } from "../graft/graft-records";
import { createThreadRecords, type ThreadRecords } from "../records/thread-records";
import { createWorktreeCleanup, type WorktreeCleanup } from "../worktrees/cleanup";
import { createWorktreeRecords } from "../worktrees/worktree-records";
import { createWorktrees, type Worktrees } from "../worktrees/worktrees";
import { createTreeCloseRecords } from "./close-records";
import { createTreeClose, type TreeClose } from "./tree-close";

export type TreeLifecycle = {
  readonly worktrees: Worktrees;
  readonly cleanup: WorktreeCleanup;
  readonly close: TreeClose;
  readonly graft: Graft;
  /** Starts cleanup on record changes and runs the startup sweep (CL-5). Resolves after it. */
  start(): Promise<void>;
  stop(): void;
};

export function createTreeLifecycle({
  store,
  records,
  registry,
  dataDir,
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
  log: Logger;
  now?: () => number;
  /** How often a worktree waiting on a running node is checked again. */
  retryMs?: number;
}): TreeLifecycle {
  const worktreeRecords = createWorktreeRecords({ store });
  const worktrees = createWorktrees({ records, worktrees: worktreeRecords, dataDir, now, log });
  const cleanup = createWorktreeCleanup({
    records,
    worktrees: worktreeRecords,
    registry,
    log,
    now,
    ...(retryMs === undefined ? {} : { retryMs }),
  });
  const close = createTreeClose({
    records,
    worktrees: worktreeRecords,
    closes: createTreeCloseRecords({ store }),
    registry,
    log,
    now,
  });
  const graft = createGraft({
    records,
    worktrees: worktreeRecords,
    grafts: createGraftRecords({ store }),
    log,
    now,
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
          throw new ApiRouteError({
            status: 409,
            code: "tree_busy",
            message: result.message,
            liveThreads: result.liveThreads,
          });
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
}

/** The lifecycle as a feature of its own. */
export function createTreeLifecycleFeature({
  registry,
  records,
  now,
  retryMs,
}: {
  registry: HarnessRegistry;
  /** The server's shared `ThreadRecords`; absent: the feature makes its own. */
  records?: ThreadRecords;
  now?: () => number;
  retryMs?: number;
}): ServerFeature {
  let lifecycle: TreeLifecycle | undefined;
  return {
    name: "tree-lifecycle",
    async routes({ api, store, paths, log }) {
      lifecycle = createTreeLifecycle({
        store,
        records: records ?? createThreadRecords({ store }),
        registry,
        dataDir: paths.dataDir,
        log,
        ...(now === undefined ? {} : { now }),
        ...(retryMs === undefined ? {} : { retryMs }),
      });
      registerLifecycleRoutes({ api, lifecycle });
      await lifecycle.start();
    },
    close: () => lifecycle?.stop(),
  };
}
