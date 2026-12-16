import { describe, expect, it } from "vitest";
import { addTag, FULL_MESSAGE, tagCompletions } from "../tag-input";

describe("addTag", () => {
  it("normalises: trims, lowercases and maps spaces to -", () => {
    expect(addTag(["web"], "  UI   Polish ")).toEqual({
      kind: "added",
      tag: "ui-polish",
      tags: ["web", "ui-polish"],
    });
  });

  it("ignores empty input", () => {
    expect(addTag([], "   ")).toEqual({ kind: "empty" });
  });

  it("reports a tag the thread already has", () => {
    expect(addTag(["web"], "Web")).toEqual({ kind: "duplicate", tag: "web" });
  });

  it("rejects an invalid tag with a reason", () => {
    expect(addTag([], "-lead")).toMatchObject({ kind: "invalid", tag: "-lead" });
    expect(addTag([], "a/b")).toMatchObject({
      kind: "invalid",
      message: expect.stringMatching(/letters, digits/),
    });
    expect(addTag([], "x".repeat(25))).toMatchObject({
      kind: "invalid",
      message: "A tag is at most 24 characters.",
    });
  });

  it("refuses a ninth tag", () => {
    const eight = ["a", "b", "c", "d", "e", "f", "g", "h"];
    expect(addTag(eight, "i")).toEqual({ kind: "full", message: FULL_MESSAGE });
    expect(addTag(eight.slice(1), "i")).toMatchObject({
      kind: "added",
      tags: [...eight.slice(1), "i"],
    });
  });
});

describe("tagCompletions", () => {
  const existing = ["web", "server", "web-perf", "ui", "a11y-web", "web"];

  it("lists prefix matches first, then substring matches, minus the thread's tags", () => {
    // "web" itself is what is typed, so it is not offered again.
    expect(tagCompletions({ query: "Web", existing, current: ["web-perf"] })).toEqual(["a11y-web"]);
    expect(tagCompletions({ query: "we", existing, current: [] })).toEqual([
      "web",
      "web-perf",
      "a11y-web",
    ]);
  });

  it("offers every unused tag for an empty query, sorted and capped", () => {
    expect(tagCompletions({ query: "", existing, current: ["ui"], limit: 3 })).toEqual([
      "a11y-web",
      "server",
      "web",
    ]);
  });
});
