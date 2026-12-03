/**
 * Tree workflow K10: a feature root's spend record.
 *
 * A feature root gets a launch estimate from M1's baseline cost per thread. The server keeps the
 * tree's spend current and shows it next to the estimate. Nothing stops or pauses a tree for its
 * spend: K10 first capped spend and paused automatic turns at the cap, and was changed on
 * 2026-12-03 to track spend only.
 */
import { z } from "zod";

/**
 * M1's baseline cost per thread, in US dollars: two measured trees (2026-11-28) spent $32.76 over 4
 * threads and $8.55 over 17, so $41.31 over 21 threads.
 */
export const BASELINE_USD_PER_THREAD = 41.31 / 21;

/**
 * Not strict on purpose: stored roots from before 2026-12-03 also carry the old cap (`usd`) and
 * pause time (`overAt`). Parsing drops them, so they are never read and the next write removes them.
 */
export const TreeBudgetSchema = z.object({
  /** The launch estimate: plan nodes plus the root, times the baseline cost per thread. */
  estimateUsd: z.number().nonnegative().optional(),
  /** The tree's spend at the last check; updated in steps of {@link SPEND_STEP_USD}. */
  spentUsd: z.number().nonnegative().default(0),
});
export type TreeBudget = z.infer<typeof TreeBudgetSchema>;

/** The stored spend moves only by at least this much, so a tree does not commit on every run. */
export const SPEND_STEP_USD = 0.25;

/** The launch estimate for a plan of `nodes` nodes: each node plus the root, at the baseline. */
export function budgetEstimate(nodes: number): number {
  return roundCents((nodes + 1) * BASELINE_USD_PER_THREAD);
}

/** A new spend record for a plan of `nodes` nodes. */
export function launchBudget(nodes: number): TreeBudget {
  return { estimateUsd: budgetEstimate(nodes), spentUsd: 0 };
}

/** Dollars with cents: `$12.50`. */
export function money(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

/** The feature bar's line: the spend, and the launch estimate when there is one. */
export function spendLine(budget: TreeBudget): string {
  const spent = money(budget.spentUsd);
  return budget.estimateUsd === undefined
    ? spent
    : `${spent} (estimate ${money(budget.estimateUsd)})`;
}

function roundCents(usd: number): number {
  return Math.round(usd * 100) / 100;
}
