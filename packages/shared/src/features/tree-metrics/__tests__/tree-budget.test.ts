import { describe, expect, it } from "vitest";
import { BASELINE_USD_PER_THREAD, launchBudget, spendLine, TreeBudgetSchema } from "../tree-budget";

describe("tree spend record (K10)", () => {
  it("starts a launch with the baseline estimate and no spend", () => {
    const five = launchBudget(5);
    expect(five.estimateUsd).toBeCloseTo(6 * BASELINE_USD_PER_THREAD, 2);
    expect(five.spentUsd).toBe(0);
  });

  it("shows the spend, with the estimate when there is one", () => {
    expect(spendLine({ spentUsd: 23.02, estimateUsd: 11.8 })).toBe("$23.02 (estimate $11.80)");
    expect(spendLine({ spentUsd: 3 })).toBe("$3.00");
  });

  it("drops the old cap and pause time from a stored root", () => {
    const stored = { usd: 18, estimateUsd: 9, spentUsd: 23.02, overAt: 1 };
    expect(TreeBudgetSchema.parse(stored)).toEqual({ estimateUsd: 9, spentUsd: 23.02 });
  });
});
