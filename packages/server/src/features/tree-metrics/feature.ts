/**
 * Tree workflow metrics and spend.
 *
 * - `GET /roots/:id/metrics` (M1): one tree's turns by kind, tokens and cost, Needs-you stops, and
 *   prompt-cache use by idle gap. Read only, from Storage.
 * - K10: the budget watch keeps each feature root's spend current and pauses the tree at its
 *   budget; `PUT /roots/:id/budget` sets the budget.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type SetTreeBudgetResponse } from "@pi-canopy/shared/api/endpoints";
import type { TreeMetrics } from "@pi-canopy/shared/tree-metrics/tree-metrics";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import type { ThreadsFeature } from "@/features/threads/feature";
import { appendNotice, harnessThreadWriter } from "@/features/threads/thread-writes";
import { type BudgetWatch, watchBudgets } from "./budget-watch";
import { collectTreeTurns } from "./collect-turns";
import { harnessSpend } from "./tree-spend";
import { aggregateTreeMetrics } from "./tree-metrics";

export function createTreeMetricsFeature({
  threads,
}: {
  threads: Pick<ThreadsFeature, "projection">;
}): ServerFeature {
  let budgets: BudgetWatch | undefined;
  return {
    name: "tree-metrics",
    routes({ api, storage, harness, log }) {
      const projection = threads.projection();
      const context = BACKGROUND_CONTEXT;
      const watch = watchBudgets({
        projection,
        spend: harnessSpend(harness, context),
        updateThread: harnessThreadWriter(harness, projection, context),
        notice: (threadId, data) => appendNotice({ harness, projection, threadId, data }),
        log,
      });
      budgets = watch;
      watch.start().catch((err: unknown) => log.error({ err }, "budget watch did not start"));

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

      const set = apiRoutes.setTreeBudget;
      api.put(
        set.path,
        zValidator("param", set.params, (r) => (r.success ? undefined : badRequest(r.error))),
        zValidator("json", set.body, (r) => (r.success ? undefined : badRequest(r.error))),
        async (c) => {
          const budget = await watch.setBudget(c.req.valid("param").id, c.req.valid("json").usd);
          if (budget === undefined) {
            return apiErrorResponse({
              status: 404,
              code: "not_found",
              message: "No such feature root",
            });
          }
          return c.json({ budget } satisfies SetTreeBudgetResponse);
        },
      );
    },
    close() {
      budgets?.stop();
    },
  };
}
