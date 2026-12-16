import { z } from "zod";
import {
  ThreadAccessSchema,
  ThreadSkillsViewSchema,
  ToolCallCountSchema,
} from "../../tree-metrics/thread-stats";
import { TodoItemSchema } from "../../todos/todo";
import { TsSchema } from "../keys";

const Count = z.number().int().min(0);

/** The context gauge. Null on the overview before the first model request. */
export const ContextGaugeSchema = z.object({
  tokens: Count,
  /** Display string, provider included when the harness has one (Q14). */
  model: z.string(),
  /** Null when the harness does not know the model's window. */
  window: z.number().int().min(1).nullable(),
  /** Where the harness compacts on its own. Null: never, or unknown. */
  compactAt: Count.nullable(),
});
export type ContextGauge = z.infer<typeof ContextGaugeSchema>;

/**
 * Usage totals for one thread. `null` fields were not reported by the harness (US-2); `0` is a
 * real zero.
 */
export const UsageTotalsViewSchema = z.object({
  requests: Count,
  input: Count,
  output: Count,
  cacheRead: Count.nullable(),
  cacheWrite: Count.nullable(),
  /** USD. */
  cost: z.number().min(0).nullable(),
});
export type UsageTotalsView = z.infer<typeof UsageTotalsViewSchema>;

/** `GET /threads/:id/overview`: the Overview tab, Context & usage included. */
export const ThreadOverviewSchema = z.object({
  context: ContextGaugeSchema.nullable(),
  /** Null: the harness reports no usage at all. */
  usage: UsageTotalsViewSchema.nullable(),
  toolCalls: z.array(ToolCallCountSchema),
  turns: Count,
  workingMs: Count,
  lastRunAt: TsSchema.nullable(),
  owns: z.array(z.string()).nullable(),
  skills: ThreadSkillsViewSchema,
  todos: z.array(TodoItemSchema).nullable(),
  access: ThreadAccessSchema,
});
export type ThreadOverview = z.infer<typeof ThreadOverviewSchema>;

/** `GET /threads/:id/diff`: the patch only. Parsing it stays in the web. */
export const DiffViewSchema = z.object({ patch: z.string() });
export type DiffView = z.infer<typeof DiffViewSchema>;
