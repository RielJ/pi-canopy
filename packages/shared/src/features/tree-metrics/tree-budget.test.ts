import { describe, expect, it } from "vitest";
import {
  BASELINE_USD_PER_THREAD,
  budgetLine,
  launchBudget,
  MIN_BUDGET_USD,
  overshoot,
  raisedBudget,
} from "./tree-budget";

describe("tree budget (K10)", () => {
  it("sets a launch budget of twice the baseline estimate, never under the minimum", () => {
    const five = launchBudget(5);
    const estimate = 6 * BASELINE_USD_PER_THREAD;
    expect(five.estimateUsd).toBeCloseTo(estimate, 2);
    // 6 threads at the baseline is about $11.80; twice that, rounded up, is $24.
    expect(five.usd).toBe(24);
    expect(five.spentUsd).toBe(0);
    expect(launchBudget(0).usd).toBe(MIN_BUDGET_USD);
  });

  it("reports the overshoot past the budget, and none below it", () => {
    expect(overshoot({ usd: 10, spentUsd: 12.345 })).toBe(2.35);
    expect(overshoot({ usd: 10, spentUsd: 9 })).toBe(0);
    expect(budgetLine({ usd: 10, spentUsd: 12.5 })).toBe("$12.50 of $10.00, $2.50 over");
    expect(budgetLine({ usd: 25, spentUsd: 3 })).toBe("$3.00 of $25.00");
  });

  it("offers a raise above the spend, so one raise lifts the pause", () => {
    expect(raisedBudget({ usd: 10, spentUsd: 12.5 })).toBe(19);
    expect(raisedBudget({ usd: 20, spentUsd: 3 })).toBe(30);
  });
});
