import { z } from "zod";
import { TreeIdSchema, TsSchema } from "../keys";

/**
 * What started a turn, read from the input that opened it: a `brief` (a plan or brief), a `build`
 * (a node's first turn), a `completion` (the summary after Done), a `fork_settle`, `judge` or
 * `roll_up` (a parent reading its children), a `head_wake` (an event woke the HEAD or driver), a
 * `question` and its `answer`, a `message`, a `reopen`, a `rebase`, a `nudge`, a `gate_fix`, a
 * `review`, or `user` (anything else you typed).
 */
export const TURN_KINDS = [
  "brief",
  "build",
  "completion",
  "fork_settle",
  "judge",
  "roll_up",
  "head_wake",
  "question",
  "answer",
  "message",
  "reopen",
  "rebase",
  "nudge",
  "gate_fix",
  "review",
  "user",
] as const;
export const TurnKindSchema = z.enum(TURN_KINDS);
export type TurnKind = z.infer<typeof TurnKindSchema>;

/** Idle time before a request, since the previous request in the same conversation. */
export const IDLE_GAPS = ["first", "under_1m", "1m_to_5m", "5m_to_60m", "over_60m"] as const;
export const IdleGapSchema = z.enum(IDLE_GAPS);
export type IdleGap = z.infer<typeof IdleGapSchema>;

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

/** Per-tree metrics. No screen reads them yet. */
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
  /** Times the project's checks kept a node's work from landing. Null when none ran. */
  failedChecks: Count.nullable(),
  /** Nodes that were done and got new work. Null when the tree has nodes from before it was kept. */
  reopenedNodes: Count.nullable(),
  /** Nodes that ever reported they were blocked. Null like `reopenedNodes`. */
  blockedNodes: Count.nullable(),
  mergedNodes: Count,
  /** All tokens of the tree, cached ones too, per merged node. Null when either is unknown. */
  tokensPerMergedNode: z.number().min(0).nullable(),
  startedAt: TsSchema.nullable(),
  endedAt: TsSchema.nullable(),
});
export type TreeMetricsView = z.infer<typeof TreeMetricsViewSchema>;
