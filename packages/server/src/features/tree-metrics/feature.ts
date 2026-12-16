/**
 * Tree workflow metrics and spend.
 *
 * - `GET /roots/:id/metrics` (M1): one tree's turns by kind, tokens and cost, Needs-you stops, and
 *   prompt-cache use by idle gap. Read only, from Storage.
 * - K10: the spend watch keeps each feature root's spend current. Spend is only tracked.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { zValidator } from "@hono/zod-validator";
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type { ThreadStats } from "@pi-canopy/shared/tree-metrics/thread-stats";
import type { TreeMetrics } from "@pi-canopy/shared/tree-metrics/tree-metrics";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import type { ThreadsFeature } from "@/features/threads/feature";
import { harnessThreadWriter } from "@/features/threads/thread-writes";
import { type SpendWatch, watchSpend } from "./spend-watch";
import { collectTreeTurns } from "./collect-turns";
import {
  collectThreadStats,
  modelLimitsFrom,
  NO_ACCESS,
  NO_SKILLS,
  type ThreadAccessOf,
  type ThreadSkillsOf,
} from "./thread-stats";
import { piThreadStats } from "./pi-thread-stats";
import type { UsageSummary } from "@/features/engine/usage/usage-ledger";
import type { SkillsFeature } from "@/features/skills/feature";
import { harnessSpend } from "./tree-spend";
import { aggregateTreeMetrics } from "./tree-metrics";

export function createTreeMetricsFeature({
  threads,
  skills,
  accessOf = async () => NO_ACCESS,
  piUsage,
}: {
  threads: Pick<ThreadsFeature, "projection">;
  /** Fills the stats' skills (SP-11); without it, every thread reports none. */
  skills?: Pick<SkillsFeature, "threadSkills">;
  /** Fills the stats' access (the runs feature); without it, every thread reports none. */
  accessOf?: ThreadAccessOf;
  /** A pi node's spend (the pi-trees feature); undefined for any other id. */
  piUsage?: (id: string) => { summary: UsageSummary } | undefined;
}): ServerFeature {
  let spendWatch: SpendWatch | undefined;
  return {
    name: "tree-metrics",
    routes({ api, storage, harness, models, modelConfig, log }) {
      const projection = threads.projection();
      const context = BACKGROUND_CONTEXT;
      const watch = watchSpend({
        projection,
        spend: harnessSpend(harness, context),
        updateThread: harnessThreadWriter(harness, projection, context),
        log,
      });
      spendWatch = watch;
      watch.start().catch((err: unknown) => log.error({ err }, "spend watch did not start"));

      const route = apiRoutes.treeMetrics;
      api.get(
        route.path,
        zValidator("param", route.params, (r) => (r.success ? undefined : badRequest(r.error))),
        async (c) => {
          const rootId = c.req.valid("param").id;
          const tree = await collectTreeTurns({ storage, rootId, context });
          if (tree === undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such tree" });
          }
          return c.json(aggregateTreeMetrics(tree) satisfies TreeMetrics);
        },
      );

      const limitsOf = modelLimitsFrom({ models, modelConfig });
      const skillsOf: ThreadSkillsOf = async ({ thread, readPaths }) => {
        const root = projection.thread(thread.rootId)?.doc;
        if (skills === undefined || root === undefined) return NO_SKILLS;
        return skills.threadSkills({ thread, root, readPaths });
      };
      const statsRoute = apiRoutes.threadStats;
      api.get(
        statsRoute.path,
        zValidator("param", statsRoute.params, (r) =>
          r.success ? undefined : badRequest(r.error),
        ),
        async (c) => {
          const id = c.req.valid("param").id;
          const pi = piUsage?.(id);
          if (pi !== undefined) {
            return c.json(piThreadStats({ summary: pi.summary, limitsOf }) satisfies ThreadStats);
          }
          const thread = projection.thread(id);
          if (thread === undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
          }
          const stats = await collectThreadStats({
            storage,
            read: harness,
            thread,
            limitsOf,
            skillsOf,
            accessOf,
            context,
          });
          return c.json(stats satisfies ThreadStats);
        },
      );
    },
    close() {
      spendWatch?.stop();
    },
  };
}
