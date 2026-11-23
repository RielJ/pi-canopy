import { describe, expect, it } from "vitest";
import { buildLocation, FALLBACK_SLUG, MAX_SLUG_LENGTH, shortThreadId, threadSlug } from "./naming";

describe("threadSlug", () => {
  it.each([
    ["Fix the login bug", "fix-the-login-bug"],
    ["Fix ÜBER bug!", "fix-ueber-bug"],
    ["Привет мир", "privet-mir"],
    ["Ελληνικά", "ellinika"],
    ["🚀 launch", "launch"],
    ["fooBar API", "foobar-api"],
    ["  --a__b..c--  ", "a-b-c"],
    ["feature/x: y", "feature-x-y"],
  ])("%j → %j", (title, slug) => {
    expect(threadSlug(title)).toBe(slug);
  });

  it.each(["", "   ", "---", "日本語のタイトル", "🚀🚀"])("falls back for %j", (title) => {
    expect(threadSlug(title)).toBe(FALLBACK_SLUG);
  });

  it("bounds the length and never ends in a dash", () => {
    const slug = threadSlug(`${"a".repeat(MAX_SLUG_LENGTH - 1)} bbbb`);
    expect(slug).toBe("a".repeat(MAX_SLUG_LENGTH - 1));
    expect(threadSlug("x".repeat(500))).toHaveLength(MAX_SLUG_LENGTH);
  });

  it("only emits lowercase ASCII letters, digits and dashes", () => {
    for (const title of ["ÀÉÎõü ßtraße", "a\u0000b\nc\td", "東京 Tokyo 2026", "C:\\path\\..\\x"]) {
      expect(threadSlug(title)).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });
});

describe("shortThreadId", () => {
  it("zero-pads Durable's integer ids", () => {
    expect(shortThreadId("42")).toBe("000042");
    expect(shortThreadId("123456")).toBe("123456");
  });

  it("hashes longer or unusual ids to six hex digits", () => {
    expect(shortThreadId("1234567")).toMatch(/^[0-9a-f]{6}$/);
    expect(shortThreadId("ABC")).toMatch(/^[0-9a-f]{6}$/);
    expect(shortThreadId("1234567")).toBe(shortThreadId("1234567"));
    expect(shortThreadId("1234567")).not.toBe(shortThreadId("1234568"));
  });
});

describe("buildLocation", () => {
  it("follows FR-23", () => {
    expect(
      buildLocation({ dataDir: "/data", rootId: "7", threadId: "42", title: "Add OAuth" }),
    ).toEqual({
      kind: "ok",
      path: "/data/worktrees/7/add-oauth-000042",
      branch: "pi-canopy/add-oauth-000042",
    });
  });

  it("uses the fallback slug for an empty title", () => {
    const location = buildLocation({ dataDir: "/d", rootId: "1", threadId: "9", title: "" });
    expect(location).toMatchObject({ kind: "ok", branch: "pi-canopy/thread-000009" });
  });

  it("rejects a root id that would escape the worktrees folder", () => {
    for (const rootId of ["..", "a/b", "", "-x"]) {
      expect(buildLocation({ dataDir: "/d", rootId, threadId: "1", title: "t" }).kind).toBe(
        "invalid",
      );
    }
    expect(buildLocation({ dataDir: "/d", rootId: "1", threadId: "", title: "t" }).kind).toBe(
      "invalid",
    );
  });
});
