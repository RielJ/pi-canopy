import { describe, expect, it } from "vitest";
import { fullDate, relativeDate } from "../relative-date";

const NOW = new Date(2026, 11, 5, 12, 0, 0).getTime();
const S = 1000;
const M = 60 * S;
const H = 60 * M;
const D = 24 * H;

describe("relativeDate (SP-17)", () => {
  it("is relative under 30 days, at each boundary", () => {
    expect(relativeDate(NOW, NOW)).toBe("just now");
    expect(relativeDate(NOW + 5 * S, NOW)).toBe("just now");
    expect(relativeDate(NOW - 59 * S, NOW)).toBe("just now");
    expect(relativeDate(NOW - 60 * S, NOW)).toBe("1m ago");
    expect(relativeDate(NOW - 59 * M, NOW)).toBe("59m ago");
    expect(relativeDate(NOW - 60 * M, NOW)).toBe("1h ago");
    expect(relativeDate(NOW - 23 * H, NOW)).toBe("23h ago");
    expect(relativeDate(NOW - 24 * H, NOW)).toBe("1d ago");
    expect(relativeDate(NOW - 29 * D, NOW)).toBe("29d ago");
  });

  it("is absolute from 30 days, with the year only for another year", () => {
    expect(relativeDate(NOW - 30 * D, NOW, "en-US")).toBe("on Nov 5");
    expect(relativeDate(new Date(2025, 10, 12).getTime(), NOW, "en-US")).toBe("on Nov 12, 2025");
  });

  it("gives the full local date and time for the tooltip", () => {
    expect(fullDate(NOW, "en-US")).toMatch(/^Saturday, December 5, 2026 at 12:00\sPM$/);
  });
});
