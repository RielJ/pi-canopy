import { describe, expect, it } from "vitest";
import {
  MAX_TAGS_PER_THREAD,
  normalizeTag,
  TagInputSchema,
  TagListInputSchema,
  TagListSchema,
  TagSchema,
} from "../tags";

describe("normalizeTag", () => {
  it("trims, lowercases and maps whitespace runs to one dash", () => {
    expect(normalizeTag("  Auth  Flow\t2 ")).toBe("auth-flow-2");
  });
});

describe("TagSchema", () => {
  it.each(["a", "api", "auth-flow", "v2", "0-day", "a".repeat(24)])("accepts %s", (tag) => {
    expect(TagSchema.parse(tag)).toBe(tag);
  });

  it.each(["", "-lead", "Auth", "auth flow", "a_b", "é", "a".repeat(25)])("rejects %j", (tag) => {
    expect(TagSchema.safeParse(tag).success).toBe(false);
  });
});

describe("TagInputSchema", () => {
  it("normalises before validating", () => {
    expect(TagInputSchema.parse(" Data Model ")).toBe("data-model");
  });

  it("rejects input still invalid after normalising", () => {
    expect(TagInputSchema.safeParse("  ").success).toBe(false);
    expect(TagInputSchema.safeParse("ship it!").success).toBe(false);
    expect(TagInputSchema.safeParse("-x").success).toBe(false);
  });
});

describe("TagListSchema", () => {
  it("accepts up to the limit of unique tags", () => {
    const tags = Array.from({ length: MAX_TAGS_PER_THREAD }, (_, i) => `t${i}`);
    expect(TagListSchema.parse(tags)).toEqual(tags);
  });

  it("rejects duplicates and more than the limit", () => {
    expect(TagListSchema.safeParse(["a", "a"]).success).toBe(false);
    const tags = Array.from({ length: MAX_TAGS_PER_THREAD + 1 }, (_, i) => `t${i}`);
    expect(TagListSchema.safeParse(tags).success).toBe(false);
  });
});

describe("TagListInputSchema", () => {
  it("normalises and drops duplicates in first-seen order", () => {
    expect(TagListInputSchema.parse(["API", "ui", " api "])).toEqual(["api", "ui"]);
  });

  it("counts the limit after dropping duplicates", () => {
    const tags = Array.from({ length: MAX_TAGS_PER_THREAD }, (_, i) => `t${i}`);
    expect(TagListInputSchema.parse([...tags, "T0"])).toEqual(tags);
    expect(TagListInputSchema.safeParse([...tags, "extra"]).success).toBe(false);
  });

  it("rejects an invalid tag", () => {
    expect(TagListInputSchema.safeParse(["ok", "not/ok"]).success).toBe(false);
  });
});
