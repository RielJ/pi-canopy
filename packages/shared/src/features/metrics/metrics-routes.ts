import { z } from "zod";
import type { ContractRoute } from "../route";
import { TreeIdSchema } from "../keys";
import { TreeMetricsViewSchema } from "./tree-metrics";

export const TreeParamsSchema = z.object({ id: TreeIdSchema });

/** What a tree cost: tokens, turns and the time it waited for the user. */
export const metricsRoutes = {
  treeMetrics: {
    method: "GET",
    path: "/roots/:id/metrics",
    params: TreeParamsSchema,
    response: TreeMetricsViewSchema,
  },
} as const satisfies Record<string, ContractRoute>;
