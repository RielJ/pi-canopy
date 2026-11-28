/**
 * Tree workflow K10: a per-tree spend cap.
 *
 * A feature root gets a budget at launch, from an estimate based on M1's baseline. When the tree's
 * spend reaches the budget, the server starts no new automatic turn in it (build start, reopen
 * feedback, cascade wake, regression or conflict wake, roll-up). Running turns finish, so spend can
 * pass the budget; the overshoot is shown. You are pinged once. A user message still sends.
 * Raising the budget above the spend lifts the pause.
 */
import { z } from "zod";

/**
 * M1's baseline cost per thread, in US dollars: two measured trees (2026-11-28) spent $32.76 over 4
 * threads and $8.55 over 17, so $41.31 over 21 threads.
 */
export const BASELINE_USD_PER_THREAD = 41.31 / 21;

/** The default budget is the estimate times this, so a normal tree does not hit it. */
export const BUDGET_HEADROOM = 2;

/** No default budget is below this. */
export const MIN_BUDGET_USD = 10;

export const TreeBudgetSchema = z.strictObject({
  /** The cap, in US dollars. */
  usd: z.number().positive(),
  /** The launch estimate: plan nodes plus the root, times the baseline cost per thread. */
  estimateUsd: z.number().nonnegative().optional(),
  /** The tree's spend at the last check; updated in steps of {@link SPEND_STEP_USD}. */
  spentUsd: z.number().nonnegative().default(0),
  /** When spend reached `usd`. Present: automatic turns are paused. */
  overAt: z.number().optional(),
});
export type TreeBudget = z.infer<typeof TreeBudgetSchema>;

/** The stored spend moves only by at least this much, so a tree does not commit on every run. */
export const SPEND_STEP_USD = 0.25;

/** The launch estimate for a plan of `nodes` nodes: each node plus the root, at the baseline. */
export function budgetEstimate(nodes: number): number {
  return roundCents((nodes + 1) * BASELINE_USD_PER_THREAD);
}

/** The default budget for that estimate, in whole dollars. */
export function defaultBudget(estimateUsd: number): number {
  return Math.max(MIN_BUDGET_USD, Math.ceil(estimateUsd * BUDGET_HEADROOM));
}

/** A new budget for a plan of `nodes` nodes. */
export function launchBudget(nodes: number): TreeBudget {
  const estimateUsd = budgetEstimate(nodes);
  return { usd: defaultBudget(estimateUsd), estimateUsd, spentUsd: 0 };
}

/** How far spend is past the budget, or 0. */
export function overshoot(budget: Pick<TreeBudget, "usd" | "spentUsd">): number {
  return roundCents(Math.max(0, budget.spentUsd - budget.usd));
}

/** The Raise budget offer: half again above the budget or the spend, whichever is higher. */
export function raisedBudget(budget: Pick<TreeBudget, "usd" | "spentUsd">): number {
  return Math.ceil(Math.max(budget.usd, budget.spentUsd) * 1.5);
}

/** Dollars with cents: `$12.50`. */
export function money(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

/** The feature bar's line: spend against the budget, with any overshoot. */
export function budgetLine(budget: Pick<TreeBudget, "usd" | "spentUsd">): string {
  const over = overshoot(budget);
  const line = `${money(budget.spentUsd)} of ${money(budget.usd)}`;
  return over > 0 ? `${line}, ${money(over)} over` : line;
}

function roundCents(usd: number): number {
  return Math.round(usd * 100) / 100;
}
