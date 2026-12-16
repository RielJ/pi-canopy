import { z } from "zod";
import type { ContractRoute } from "../route";
import { TreeIdSchema } from "../keys";
import { TreeMetricsViewSchema } from "./tree-metrics";

export const TreeParamsSchema = z.object({ id: TreeIdSchema });

/** P2 tree metrics. Designed and schematized, not built yet. */
export const metricsRoutes = {
  treeMetrics: {
    method: "GET",
    path: "/roots/:id/metrics",
    params: TreeParamsSchema,
    response: TreeMetricsViewSchema,
    deferred: true,
  },
} as const satisfies Record<string, ContractRoute>;
