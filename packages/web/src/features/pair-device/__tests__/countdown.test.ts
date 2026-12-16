import { describe, expect, it } from "vitest";
import { formatCountdown } from "../countdown";

describe("formatCountdown", () => {
  it("prints minutes and zero-padded seconds", () => {
    expect(formatCountdown(5 * 60_000)).toBe("5:00");
    expect(formatCountdown(4 * 60_000 + 32_000)).toBe("4:32");
    expect(formatCountdown(9_000)).toBe("0:09");
  });

  it("rounds a part second up and stops at 0:00", () => {
    expect(formatCountdown(4 * 60_000 + 31_200)).toBe("4:32");
    expect(formatCountdown(1)).toBe("0:01");
    expect(formatCountdown(0)).toBe("0:00");
    expect(formatCountdown(-3_000)).toBe("0:00");
  });
});
