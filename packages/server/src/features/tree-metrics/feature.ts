/**
 * `GET /roots/:id/metrics` (tree workflow M1): one tree's turns by kind, tokens and cost, Needs-you
 * stops, and prompt-cache use by idle gap. Read only, from Storage.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { zValidator } from "@hono/zod-validator";
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type { TreeMetrics } from "@pi-canopy/shared/tree-metrics/tree-metrics";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import { collectTreeTurns } from "./collect-turns";
import { aggregateTreeMetrics } from "./tree-metrics";

export function createTreeMetricsFeature(): ServerFeature {
  return {
    name: "tree-metrics",
    routes({ api, storage }) {
      const route = apiRoutes.treeMetrics;
      api.get(
        route.path,
        zValidator("param", route.params, (r) => (r.success ? undefined : badRequest(r.error))),
        async (c) => {
          const rootId = c.req.valid("param").id;
          const tree = await collectTreeTurns({ storage, rootId, context: BACKGROUND_CONTEXT });
          if (tree === undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such tree" });
          }
          return c.json(aggregateTreeMetrics(tree) satisfies TreeMetrics);
        },
      );
    },
  };
}
