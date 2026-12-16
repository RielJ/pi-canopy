import { describe, expect, it } from "vitest";
import { formatRelativeTime } from "../relative-time";

const NOW = Date.UTC(2026, 10, 24, 12, 0, 0);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

describe("formatRelativeTime", () => {
  it("reads just now under 45 seconds", () => {
    expect(formatRelativeTime(NOW - 30_000, NOW)).toBe("just now");
  });

  it("shortens minutes to m", () => {
    expect(formatRelativeTime(NOW - 5 * MINUTE, NOW)).toBe("5m");
  });

  it("falls back to a short date after 7 days", () => {
    const at = NOW - 10 * DAY;
    const expected = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(
      at,
    );
    expect(formatRelativeTime(at, NOW)).toBe(expected);
  });
});
