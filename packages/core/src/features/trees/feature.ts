/**
 * Trees and threads: records in `canopy.sqlite`, the read model over them, and the read routes
 * plus `POST /roots`. Sync topics (cp6b) and worktrees, close and children (cp6c) build on it.
 */
import type { HarnessId } from "@pi-canopy/shared/harness";
import { contractRoutes } from "@pi-canopy/shared/routes";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { TopicRegistry } from "@/features/sync/topics";
import { createTreeHandler } from "./create/create-tree";
import { createRequestReplays } from "./create/request-replays";
import { type ResolveRepo, resolveRepo as gitResolveRepo } from "./create/resolve-repo";
import { createReadModel } from "./read-model/read-model";
import { listRows } from "./read-model/rows";
import { createThreadRecords } from "./records/thread-records";
import { registerGraphTopic } from "./sync/graph-topic";
import { registerThreadTopic } from "./sync/thread-topic";

const threadNotFound = (id: string): ApiRouteError =>
  new ApiRouteError({ status: 404, code: "not_found", message: `No thread ${id}` });

export function createTreesFeature({
  registry,
  harness,
  resolveRepo = gitResolveRepo,
  topics,
  now = Date.now,
}: {
  registry: HarnessRegistry;
  /** The harness `POST /roots` starts a tree on. */
  harness: HarnessId;
  resolveRepo?: ResolveRepo;
  /** The sync socket's topics; the feature registers `thread` and `graph`. Absent: no live sync. */
  topics?: TopicRegistry;
  /** Wall clock for turn durations (F50). */
  now?: () => number;
}): ServerFeature {
  return {
    name: "trees",
    routes({ api, store, log }) {
      // The read model shows a harness whose cached health is unavailable as offline (FH-1). Not
      // awaited: pi's probe starts a host, which must not hold up boot.
      for (const id of registry.ids()) {
        registry.checkHealth(id).catch((error: unknown) => {
          log.error({ err: error, harness: id }, "harness health check failed");
        });
      }
      const records = createThreadRecords({ store });
      const readModel = createReadModel({ records, registry });
      if (topics !== undefined) {
        registerThreadTopic({ topics, records, registry, readModel, log, clock: now });
        registerGraphTopic({ topics, records, registry, readModel, log });
      }
      const createTree = createTreeHandler({
        records,
        registry,
        readModel,
        replays: createRequestReplays({ store }),
        resolveRepo,
        harness,
      });

      registerRoute<typeof contractRoutes.listTrees, ApiEnv>(
        api,
        contractRoutes.listTrees,
        async ({ query }) => ({
          trees: await readModel.listTrees(
            query.projectId === undefined ? {} : { projectId: query.projectId },
          ),
        }),
      );
      registerRoute<typeof contractRoutes.createTree, ApiEnv>(
        api,
        contractRoutes.createTree,
        ({ body }) => createTree(body),
      );
      registerRoute<typeof contractRoutes.listChats, ApiEnv>(
        api,
        contractRoutes.listChats,
        async ({ query }) => ({
          chats: await readModel.listChats({
            ...(query.rootId === undefined ? {} : { rootId: query.rootId }),
            ...(query.projectId === undefined ? {} : { projectId: query.projectId }),
            ...(query.archived === undefined ? {} : { archived: query.archived }),
          }),
        }),
      );
      registerRoute<typeof contractRoutes.threadHeader, ApiEnv>(
        api,
        contractRoutes.threadHeader,
        async ({ params }) => {
          const header = await readModel.header(params.id);
          if (header === undefined) throw threadNotFound(params.id);
          return { header };
        },
      );
      registerRoute<typeof contractRoutes.listRows, ApiEnv>(
        api,
        contractRoutes.listRows,
        async ({ params, query }) => {
          const page = await listRows({ records, registry, threadId: params.id, query });
          if (page.kind === "no_thread") throw threadNotFound(params.id);
          if (page.kind === "unknown_before") {
            throw new ApiRouteError({
              status: 400,
              code: "bad_request",
              message: `before: no row ${query.before ?? ""} in thread ${params.id}`,
            });
          }
          return { rows: page.rows, more: page.more };
        },
      );
    },
    close: () => registry.shutdown(),
  };
}
