import { z } from "zod";
import { IdleGapSchema, TurnKindSchema } from "../../tree-metrics/tree-metrics";
import { TreeIdSchema, TsSchema } from "../keys";

const Count = z.number().int().min(0);

/** Token totals where each number may be unreported (US-2). */
export const NullableUsageSchema = z.object({
  requests: Count,
  input: Count.nullable(),
  output: Count.nullable(),
  cacheRead: Count.nullable(),
  cacheWrite: Count.nullable(),
  cost: z.number().min(0).nullable(),
});
export type NullableUsage = z.infer<typeof NullableUsageSchema>;

/** Per-tree metrics (P2, deferred: no screen reads them today). */
export const TreeMetricsViewSchema = z.object({
  rootId: TreeIdSchema,
  title: z.string(),
  threads: Count,
  total: NullableUsageSchema.extend({ turns: Count }).nullable(),
  byKind: z.array(z.object({ kind: TurnKindSchema, turns: Count, usage: NullableUsageSchema })),
  cacheByIdleGap: z.array(
    z.object({
      gap: IdleGapSchema,
      requests: Count,
      promptTokens: Count.nullable(),
      cacheRead: Count.nullable(),
      hitRatio: z.number().min(0).max(1).nullable(),
    }),
  ),
  needsYou: z.object({ stops: Count, open: Count, totalWaitMs: Count, maxWaitMs: Count }),
  startedAt: TsSchema.nullable(),
  endedAt: TsSchema.nullable(),
});
export type TreeMetricsView = z.infer<typeof TreeMetricsViewSchema>;
