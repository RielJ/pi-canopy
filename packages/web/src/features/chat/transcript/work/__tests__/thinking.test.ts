import { describe, expect, it } from "vitest";
import { formatDuration, thinkingParts, thinkingTitle } from "../thinking";

describe("thinkingParts", () => {
  it("drops the title line from the body", () => {
    expect(
      thinkingParts("**Finding the route table**\n\nThe routes live in `app.ts`.\n- one"),
    ).toEqual({ title: "Finding the route table", body: "The routes live in `app.ts`.\n- one" });
  });

  it("keeps the lines around a title that is not first", () => {
    expect(thinkingParts("Let me look.\n## Planning\nFirst, the routes.")).toEqual({
      title: "Planning",
      body: "Let me look.\nFirst, the routes.",
    });
  });

  it("keeps the whole text when there is no title", () => {
    expect(thinkingParts("The **router** is next.\n")).toEqual({
      title: "Thinking",
      body: "The **router** is next.",
    });
  });
});

describe("thinkingTitle", () => {
  it("reads the first bold line", () => {
    expect(thinkingTitle("Let me look.\n**Planning the router**\nFirst, the routes.")).toBe(
      "Planning the router",
    );
  });

  it("reads the first heading", () => {
    expect(thinkingTitle("## Checking the tests\n\n**Later bold**")).toBe("Checking the tests");
  });

  it("ignores bold inside a sentence", () => {
    expect(thinkingTitle("The **router** is next.")).toBe("Thinking");
  });

  it("falls back to Thinking", () => {
    expect(thinkingTitle("")).toBe("Thinking");
    expect(thinkingTitle("plain thoughts\nmore")).toBe("Thinking");
  });
});

describe("formatDuration", () => {
  it("rounds to seconds and minutes", () => {
    expect(formatDuration(300)).toBe("<1s");
    expect(formatDuration(12_400)).toBe("12s");
    expect(formatDuration(60_000)).toBe("1m");
    expect(formatDuration(65_000)).toBe("1m 5s");
  });
});
