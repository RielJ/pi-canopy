import type { TreeBudgetView } from "@pi-canopy/shared/contract/grow/grow";
import { money } from "@/lib/money";

/** The feature bar's line: the spend, and the launch estimate when there is one. */
export function spendLine(budget: TreeBudgetView): string {
  const spent = money(budget.spentUsd);
  return budget.estimateUsd === undefined
    ? spent
    : `${spent} (estimate ${money(budget.estimateUsd)})`;
}
