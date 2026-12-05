import { z } from "zod";
import { UsageTotalsSchema } from "./tree-metrics";

const Count = z.int().min(0);

/**
 * The last model request's prompt size, the way pi's footer measures context (`input + output +
 * cacheRead + cacheWrite` of the last assistant message), and the model that served it.
 */
export const ThreadContextSchema = z.strictObject({
  tokens: Count,
  provider: z.string(),
  model: z.string(),
  /** The model's context window after Canopy's cap; null when the model is not in the catalog. */
  window: z.int().min(1).nullable(),
  /**
   * Where Durable starts an automatic compaction for this model: window − reserveTokens −
   * backgroundTokens. Null when compaction is off or the window is unknown.
   */
  compactAt: Count.nullable(),
});
export type ThreadContext = z.infer<typeof ThreadContextSchema>;

/** One tool name and how often this thread called it. */
export const ToolCallCountSchema = z.strictObject({
  name: z.string(),
  count: z.int().min(1),
});
export type ToolCallCount = z.infer<typeof ToolCallCountSchema>;

/**
 * `GET /threads/:id/stats` (chat side panel SP-5 to SP-8, SP-10): one thread's own requests, not
 * its children's, and not the entries a fork inherited from its parent.
 */
export const ThreadStatsSchema = z.strictObject({
  /** Null before the thread's first model request. */
  context: ThreadContextSchema.nullable(),
  usage: UsageTotalsSchema,
  /** Largest count first; ties by name. */
  toolCalls: z.array(ToolCallCountSchema),
  turns: Count,
  /** Sum of each turn's span, from its start to its last model request (ms). */
  workingMs: Count,
  /** The newest model request (epoch ms); null before the first one. */
  lastRunAt: z.number().nullable(),
  /** The plan node's `owns` globs; null when the thread has no plan node or the node sets none. */
  owns: z.array(z.string()).nullable(),
});
export type ThreadStats = z.infer<typeof ThreadStatsSchema>;
