import { describe, expect, it } from "vitest";
import { UsageViewSchema } from "../usage";

describe("UsageViewSchema", () => {
  it("keeps null (not reported) distinct from 0 (reported zero)", () => {
    const unreported = UsageViewSchema.parse({
      model: "m",
      input: 10,
      output: 5,
      cacheRead: null,
      cacheWrite: null,
    });
    const zero = UsageViewSchema.parse({
      model: "m",
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
    });
    expect(unreported.cacheRead).toBeNull();
    expect(zero.cacheRead).toBe(0);
    expect(unreported).not.toEqual(zero);
  });

  it("rejects a negative count and a missing cache field", () => {
    expect(
      UsageViewSchema.safeParse({ model: "m", input: -1, output: 0, cacheRead: 0, cacheWrite: 0 })
        .success,
    ).toBe(false);
    expect(UsageViewSchema.safeParse({ model: "m", input: 1, output: 0 }).success).toBe(false);
  });
});
