import { describe, expect, it } from "vitest";
import { parseSynthesis } from "../synthesis";

/** The text the server's `synthesisText` builds (packages/server/.../threads/lifecycle.ts). */
const SERVER_TEXT = [
  "[Fork settled] Every branch of this fork has finished. Their results:",
  "### Branch A: done\n\n**Chose** option A.\nIt was simpler.",
  "### Branch B: dropped (too slow)",
  "### Route: a: b: done\n\n(no summary)",
  "### Branch t-9: deleted",
  "Synthesize these results for the user: what was decided, where branches disagree, and what to do next.",
].join("\n\n");

describe("parseSynthesis", () => {
  it("reads one line per branch from the server's synthesis text", () => {
    expect(parseSynthesis(SERVER_TEXT)).toEqual([
      { title: "Branch A", outcome: "done", detail: "Chose option A." },
      { title: "Branch B", outcome: "dropped", detail: "too slow" },
      { title: "Route: a: b", outcome: "done", detail: "" },
      { title: "Branch t-9", outcome: "deleted", detail: "" },
    ]);
  });

  it("leaves other messages alone, including one that mentions the prefix later", () => {
    expect(parseSynthesis("What does [Fork settled] mean?")).toBeUndefined();
    expect(parseSynthesis("hello")).toBeUndefined();
  });

  it("keeps the closing instruction out of the last summary", () => {
    const text = [
      "[Fork settled] Every branch of this fork has finished. Their results:",
      "### Only: done\n\nShipped it.",
      "Synthesize these results for the user: what was decided.",
    ].join("\n\n");
    expect(parseSynthesis(text)).toEqual([
      { title: "Only", outcome: "done", detail: "Shipped it." },
    ]);
  });
});
