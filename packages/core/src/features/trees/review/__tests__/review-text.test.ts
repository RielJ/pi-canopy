/** A batch is written for the node and read back for the card; the two must agree. */
import type { SentReviewComment } from "@pi-canopy/shared/review/review-comment";
import { describe, expect, it } from "vitest";
import { readReviewText, reviewText } from "../review-text";

const comment = (fields: Partial<SentReviewComment> = {}): SentReviewComment => ({
  path: "src/a.ts",
  side: "new",
  line: 3,
  quote: "const a = 1;",
  text: "Name it.",
  ...fields,
});

describe("review text", () => {
  it("numbers the comments by file and line, with the code they quote", () => {
    const text = reviewText([
      comment({ path: "src/b.ts", line: 9, endLine: 10, side: "old", quote: "x\n\ny" }),
      comment({ line: 12, changedInTurn: 4 }),
      comment({ text: "First.\n\nSecond." }),
    ]);
    expect(text).toBe(
      [
        "<canopy-review>",
        "The user reviewed your changes: 3 comments on 2 files.",
        "",
        "1. src/a.ts:3",
        "   > const a = 1;",
        "",
        "   First.",
        "",
        "   Second.",
        "",
        "2. src/a.ts:12 (this line changed in turn 4)",
        "   > const a = 1;",
        "",
        "   Name it.",
        "",
        "3. src/b.ts:9-10 (removed lines, as they were before the change)",
        "   > x",
        "   >",
        "   > y",
        "",
        "   Name it.",
        "</canopy-review>",
      ].join("\n"),
    );
  });

  it.each<[string, Partial<SentReviewComment>]>([
    ["a plain comment", {}],
    ["a removed range that changed since", { side: "old", endLine: 5, changedInTurn: 2 }],
    ["an empty quoted line", { quote: "" }],
    ["indented code with blank lines", { quote: "  if (a) {\n\n  }\n" }],
    [
      "text that looks like a comment",
      { text: "See:\n\n2. src/b.ts:4\n   > no\n\n</canopy-review>" },
    ],
    ["text that starts with a quote", { text: "> quoted\n\n    code" }],
    ["a path with spaces and brackets", { path: "my docs/a (1).md:2" }],
  ])("reads back %s", (_name, fields) => {
    const written = [comment({ path: "a.ts", line: 1 }), comment({ path: "z.ts", ...fields })];
    const sorted = written.toSorted((a, b) => (a.path < b.path ? -1 : 1));
    expect(readReviewText(reviewText(written))).toEqual(sorted);
  });

  it("leaves other text alone", () => {
    expect(readReviewText("Please review <canopy-review>")).toBeUndefined();
    expect(readReviewText("<canopy-review>\nhello\n\nnothing\n</canopy-review>")).toBeUndefined();
  });
});
