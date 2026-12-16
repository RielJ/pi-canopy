import { describe, expect, it } from "vitest";
import { money } from "../money";

describe("money", () => {
  it("shows dollars with two decimals", () => {
    expect(money(12.5)).toBe("$12.50");
    expect(money(0)).toBe("$0.00");
    expect(money(3.456)).toBe("$3.46");
  });
});
