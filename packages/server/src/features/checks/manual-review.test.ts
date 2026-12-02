import type { GateRecord } from "@pi-canopy/shared/gate/gate";
import { describe, expect, it } from "vitest";
import { gateFailureText } from "./gate";
import {
  cutDiff,
  parseReviewReply,
  reviewRequestText,
  splitBars,
  withReview,
} from "./manual-review";

const passed: GateRecord = {
  result: "pass",
  requestId: "r",
  failures: 0,
  toParent: false,
  failed: [],
  filesOutsideOwns: [],
  manual: 1,
  at: 1,
};

describe("parseReviewReply", () => {
  it("reads the JSON verdict, also inside prose or a code fence", () => {
    expect(parseReviewReply('{"verdict":"approve"}')).toEqual({ verdict: "approve" });
    expect(
      parseReviewReply(
        'Here:\n```json\n{"verdict":"fix","feedback":"Bar 1: no empty state."}\n```',
      ),
    ).toEqual({ verdict: "fix", feedback: "Bar 1: no empty state." });
  });

  it("throws on a reply with no verdict, or a fix with no feedback", () => {
    expect(() => parseReviewReply("Looks good to me")).toThrow("no JSON object");
    expect(() => parseReviewReply('{"verdict":"fix"}')).toThrow("review reply:");
    expect(() => parseReviewReply('{"verdict":"maybe"}')).toThrow("review reply:");
  });
});

describe("cutDiff", () => {
  const file = (name: string, lines: number) =>
    [`diff --git a/${name} b/${name}`, ...Array.from({ length: lines }, (_, i) => `+${i}`)].join(
      "\n",
    );

  it("keeps short diffs whole", () => {
    const diff = `${file("a.ts", 3)}\n${file("b.ts", 2)}\n`;
    expect(cutDiff(diff)).toBe(`${file("a.ts", 3)}\n${file("b.ts", 2)}`);
  });

  it("cuts each file and the total, and says how much it cut", () => {
    const diff = `${file("a.ts", 10)}\n${file("b.ts", 10)}\n${file("c.ts", 10)}\n`;
    const cut = cutDiff(diff, 5, 8);
    expect(cut).toContain("diff --git a/a.ts");
    expect(cut).toContain("[6 more lines cut]");
    expect(cut).toContain("diff --git a/b.ts");
    expect(cut).toContain("[8 more lines cut]");
    expect(cut).toContain("[1 more files cut: c.ts]");
    expect(cut).not.toContain("diff --git a/c.ts");
  });

  it("cuts a huge line, as a minified file has", () => {
    const cut = cutDiff(`diff --git a/a.json b/a.json\n+${"x".repeat(5_000)}\n`);
    expect(cut.length).toBeLessThan(600);
    expect(cut).toContain("more characters cut]");
  });
});

describe("splitBars", () => {
  it("keeps bars that need you away from the reviewer", () => {
    expect(splitBars([{ bar: "Copy reads well" }, { bar: "Looks right", needsYou: true }])).toEqual(
      {
        reviewable: ["Copy reads well"],
        needsYou: ["Looks right"],
      },
    );
  });
});

describe("withReview", () => {
  it("leaves an approved gate passed", () => {
    const review = { verdict: "approve" as const, feedback: "", needsYou: [] };
    expect(withReview(passed, review, 0)).toEqual({ ...passed, review });
  });

  it("turns a fix into a gate failure on the shared budget", () => {
    const review = { verdict: "fix" as const, feedback: "Bar 1 is unmet.", needsYou: [] };
    const first = withReview(passed, review, 0);
    expect(first).toMatchObject({ result: "fail", failures: 1, toParent: false });
    expect(gateFailureText(first, 0, "parent")).toBe(
      "A reviewer checked your manual bars: Bar 1 is unmet.\nFix it, commit, and call finish again (2 retries left).",
    );
    const last = withReview({ ...passed, failures: 2 }, review, 0);
    expect(last.toParent).toBe(true);
    expect(gateFailureText(last, 0, "parent")).toContain("Your retries are used up");
  });

  it("leaves an errored review passed, for the parent to judge", () => {
    const review = { verdict: "error" as const, feedback: "timeout", needsYou: [] };
    expect(withReview(passed, review, 0)).toMatchObject({ result: "pass", review });
  });
});

describe("reviewRequestText", () => {
  it("numbers the bars and marks a missing brief or diff", () => {
    const text = reviewRequestText({
      threadId: "1",
      brief: "",
      note: "Did it.",
      bars: ["A", "B"],
      diff: "",
    });
    expect(text).toContain("Brief:\n(none)");
    expect(text).toContain("Bars to judge:\n1. A\n2. B");
    expect(text).toContain("Diff:\n(no changes)");
  });
});
