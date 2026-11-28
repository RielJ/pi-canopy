import { z } from "zod";

/**
 * Per-tree metrics (tree workflow M1): what each kind of turn in one feature tree cost, how warm
 * the prompt cache was after each idle gap, and where the tree waited on you. Every later slice
 * of the tree workflow is measured against these numbers.
 */

/**
 * What started a turn, read from the input that opened it.
 *
 * - `brief`: writing a plan or a brief (split, propose, side-quest brief).
 * - `build`: a node's first turn on its brief (Start, auto-start, plan launch).
 * - `completion`: the summary turn after Done (`auto-complete` or a Done click).
 * - `fork_settle`: the HEAD reads its settled fork group.
 * - `judge`: a sub-head reads its settled fork group and judges the children.
 * - `roll_up`: a parent reads a sub-head's roll-up.
 * - `head_wake`: the HEAD or the Improve driver is woken by an event (tree done, driver wake).
 * - `question`, `answer`: a child's question reaching its parent, and the answer reaching back.
 * - `message`: a node's `send` that reached an idle node as a new turn.
 * - `reopen`: a judge's failed verdict sends the node back to work.
 * - `rebase`: a Done node redone on its blockers' new work.
 * - `nudge`: the server tells a node its brief changed.
 * - `gate_fix`, `review`: reserved for the gate (K4) and the cheap review (K6); nothing sends
 *   them yet.
 * - `user`: anything else: a message you typed, a retry.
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

const Count = z.int().min(0);
const Amount = z.number().min(0);

/** Token and cost totals over a set of model requests. `cost` is in USD. */
export const UsageTotalsSchema = z.strictObject({
  /** Model requests (one per assistant message). */
  requests: Count,
  input: Count,
  output: Count,
  cacheRead: Count,
  cacheWrite: Count,
  cost: Amount,
});
export type UsageTotals = z.infer<typeof UsageTotalsSchema>;

/** Idle time before a request, since the previous request in the same conversation. */
export const IDLE_GAPS = ["first", "under_1m", "1m_to_5m", "5m_to_60m", "over_60m"] as const;
export const IdleGapSchema = z.enum(IDLE_GAPS);
export type IdleGap = z.infer<typeof IdleGapSchema>;

export const TurnKindMetricsSchema = z.strictObject({
  kind: TurnKindSchema,
  turns: Count,
  usage: UsageTotalsSchema,
});
export type TurnKindMetrics = z.infer<typeof TurnKindMetricsSchema>;

export const IdleGapMetricsSchema = z.strictObject({
  gap: IdleGapSchema,
  requests: Count,
  /** Prompt tokens sent: `input + cacheRead + cacheWrite`. */
  promptTokens: Count,
  cacheRead: Count,
  /** `cacheRead / promptTokens`; null when no prompt tokens were sent. */
  hitRatio: z.number().min(0).max(1).nullable(),
});
export type IdleGapMetrics = z.infer<typeof IdleGapMetricsSchema>;

export const TreeMetricsSchema = z.strictObject({
  rootId: z.string().min(1),
  title: z.string(),
  /** Threads in the tree, the HEAD included. */
  threads: Count,
  total: UsageTotalsSchema.extend({ turns: Count }),
  /** One row per kind that occurred, in `TURN_KINDS` order. */
  byKind: z.array(TurnKindMetricsSchema),
  /** One row per gap, in `IDLE_GAPS` order, including empty ones. */
  cacheByIdleGap: z.array(IdleGapMetricsSchema),
  /** Completion turns you started with Done, not the server's auto-complete. */
  doneClicks: Count,
  /** Turns that ended on `ask_user`, and how long each waited for your answer. */
  needsYou: z.strictObject({
    stops: Count,
    /** Stops you have not answered yet; they add nothing to the wait times. */
    open: Count,
    totalWaitMs: Count,
    maxWaitMs: Count,
  }),
  /** First input to last model request across the tree (epoch ms); null with no turns. */
  startedAt: Count.nullable(),
  endedAt: Count.nullable(),
  wallMs: Count.nullable(),
});
export type TreeMetrics = z.infer<typeof TreeMetricsSchema>;
