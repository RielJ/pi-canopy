/**
 * Old Durable trees become read-only archives (option1-rewrite.md S45). At start, once pi is the
 * engine for new trees, the server backs up `harness.sqlite` to `<dataDir>/backup/` and copies
 * every Durable tree not yet archived into `canopy.sqlite` (`export-durable.ts`). From then on:
 *
 * - `GET /archive/roots` names the archived trees, so the web marks them read-only.
 * - Every write to an archived thread or root answers 409 `read_only`: a send, a fork, a close,
 *   a delete. Reads still go through the Durable path until it is deleted (S47).
 *
 * The guard is listed before `threads` so it runs before their routes. The export (`exporter`)
 * is listed after `threads` and `engine`: it reads the thread projection and `canopy.sqlite`. It
 * runs in the background so a large harness does not hold up the start.
 */
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type { ArchivedRootsResponse } from "@pi-canopy/shared/archive/archive-api";
import type { Context as HonoContext, Next } from "hono";
import { apiErrorResponse } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import type { Store } from "@/features/store/open-store";
import { graphOptionsFor } from "@/features/sync/graph";
import type { ThreadsFeature } from "@/features/threads/feature";
import { ArchiveReader } from "./archive-reader";
import { durableSource } from "./durable-source";
import { backupHarness, exportDurableTrees } from "./export-durable";

export type ArchiveFeature = ServerFeature & {
  /** Runs the start-up export; list it after `threads` and `engine`. */
  readonly exporter: ServerFeature;
  /** Resolves when the start-up export finished; for tests. */
  exported(): Promise<void>;
};

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function createArchiveFeature({
  store,
  threads,
  exportOnStart,
  shortName,
  now = Date.now,
}: {
  /** `canopy.sqlite`; opened by the engine feature, read per request. */
  store: () => Store;
  threads: Pick<ThreadsFeature, "projection" | "plans" | "rows">;
  /** Archive the Durable trees at start. Off while Durable is still the default engine (tests). */
  exportOnStart: boolean;
  shortName: (modelId: string) => string;
  now?: () => number;
}): ArchiveFeature {
  let exporting: Promise<void> = Promise.resolve();

  const exporter: ServerFeature = {
    name: "archive-export",
    requires: ["threads", "engine"],
    routes({ harness, modelConfig, paths, log }) {
      if (!exportOnStart) return;
      exporting = (async () => {
        const projection = threads.projection();
        const plans = threads.plans();
        await Promise.all([projection.ready(), plans.ready()]);
        const canopy = store();
        const archived = new ArchiveReader(canopy).rootIds();
        const rows = threads.rows();
        if (rows.every((row) => archived.has(row.rootId))) return;
        const backup = backupHarness({
          harnessDb: paths.harnessDb,
          backupDir: join(paths.dataDir, "backup"),
          now,
        });
        if (backup === undefined) {
          log.warn("archive: no harness.sqlite to back up; the Durable trees stay unarchived");
          return;
        }
        log.info(backup, "archive: backed up harness.sqlite");
        const report = await exportDurableTrees({
          store: canopy,
          source: durableSource({
            harness,
            projection,
            plans,
            rows: () => rows,
            graphOptions: graphOptionsFor({
              defaultModelId: modelConfig.defaultModel?.id,
              shortName,
            }),
            context: BACKGROUND_CONTEXT,
          }),
          now,
        });
        const threadCount = report.exported.reduce((sum, root) => sum + root.threads, 0);
        log.info(
          { roots: report.exported.length, threads: threadCount, skipped: report.skipped },
          "archive: exported Durable trees",
        );
        for (const failure of report.failed) {
          log.error(failure, "archive: a Durable tree did not export; it stays writable");
        }
      })().catch((err: unknown) => log.error({ err }, "archive: export failed"));
    },
    async close() {
      await exporting;
    },
  };

  /** A write to an archived thread or root is refused. */
  function guard(param: string) {
    return async (c: HonoContext, next: Next) => {
      const id = c.req.param(param);
      if (READ_METHODS.has(c.req.method) || id === undefined) return next();
      const reader = new ArchiveReader(store());
      if (!reader.isLegacyThread(id)) return next();
      return apiErrorResponse({
        status: 409,
        code: "read_only",
        message: "This tree was made with the old engine and is read-only.",
      });
    };
  }

  return {
    name: "archive",
    exporter,
    exported: () => exporting,

    routes({ api }) {
      api.use("/threads/:id", guard("id"));
      api.use("/threads/:id/*", guard("id"));
      api.use("/roots/:id/*", guard("id"));
      api.get(apiRoutes.listArchivedRoots.path, (c) => {
        const roots = new ArchiveReader(store()).roots().map((root) => ({
          rootId: root.rootId,
          ...(root.projectId === undefined ? {} : { projectId: root.projectId }),
          title: root.title,
          exportedAt: root.exportedAt,
        }));
        return c.json({ roots } satisfies ArchivedRootsResponse);
      });
    },
  };
}
