import { describe, expect, it } from "vitest";
import { spendLine } from "../spend-line";

describe("spendLine", () => {
  it("shows the spend, with the estimate when there is one", () => {
    expect(spendLine({ spentUsd: 23.02, estimateUsd: 11.8 })).toBe("$23.02 (estimate $11.80)");
    expect(spendLine({ spentUsd: 3 })).toBe("$3.00");
  });
});
