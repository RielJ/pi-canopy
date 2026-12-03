import { describe, expect, it } from "vitest";
import {
  type AuthoredMessage,
  authoredMessages,
  splitRecent,
  stripUserWords,
  userWordsBlock,
  withUserWords,
} from "./user-words";

const user = (id: number, kind: string, text: string) => ({
  id,
  kind,
  model: [{ role: "user" as const, content: text, timestamp: 0 }],
});

describe("authoredMessages", () => {
  it("keeps the user's and the brief's messages before the cut, oldest first", () => {
    const entries = [
      user(9, "pi.user", "after the cut"),
      user(5, "canopy.node_message", "injected by pi-canopy"),
      user(3, "pi.user", "second"),
      user(1, "canopy.feature_brief", "the brief"),
      user(4, "pi.user", "  "),
    ];
    expect(authoredMessages(entries, 9)).toEqual([
      { entryId: 1, text: "the brief" },
      { entryId: 3, text: "second" },
    ]);
  });
});

describe("userWordsBlock", () => {
  const authored: AuthoredMessage[] = [
    { entryId: 1, text: "Build the parser. Always use tabs." },
    { entryId: 4, text: "Never push on Fridays." },
  ];

  it("quotes pi's standing-rules block, leaving out the task the summary already quotes", () => {
    // A budget of 0 keeps only the newest message verbatim (cut), so both others become rules.
    const withNewest = [...authored, { entryId: 6, text: "ok" }];
    expect(userWordsBlock({ authored: withNewest, taskEntryId: 1, recentCharsMax: 2 })).toBe(
      "Standing rules the user set earlier in this session, quoted verbatim. The messages they " +
        "came from were compacted away, so they are not in the summary above. They still apply. " +
        "When two conflict, the later one (lower in the list) wins.\n\n" +
        "## Standing rules (user's words, verbatim)\n- Never push on Fridays.\n\n" +
        "The user's latest messages before this point, verbatim, oldest first. `vcc_recall` with " +
        "`expand: [N]` reads any message by its #N.\n" +
        "Older messages, not quoted: #4.\n\n#6 [user]\nok",
    );
    expect(
      userWordsBlock({ authored: withNewest, taskEntryId: undefined, recentCharsMax: 2 }),
    ).toContain("- Always use tabs.\n- Never push on Fridays.\n");
  });

  it("quotes recent messages verbatim and takes no rule from them", () => {
    const block = userWordsBlock({ authored, taskEntryId: 1 });
    expect(block).not.toContain("Standing rules");
    expect(block).toMatch(/verbatim, oldest first\..*\n\n#4 \[user\]\nNever push on Fridays\.$/);
  });

  it("is empty when there is no message but the task", () => {
    expect(userWordsBlock({ authored: [authored[0]!], taskEntryId: 1 })).toBe("");
  });

  it("cuts a newest message over the budget and points at vcc_recall", () => {
    const block = userWordsBlock({
      authored: [{ entryId: 9, text: "x".repeat(30) }],
      taskEntryId: undefined,
      recentCharsMax: 10,
    });
    expect(block).toContain(
      `#9 [user]\n${"x".repeat(10)}\n…(20 more chars; \`vcc_recall\` with \`expand: [9]\` reads it all)`,
    );
  });
});

describe("splitRecent", () => {
  const m = (entryId: number, size: number) => ({ entryId, text: "x".repeat(size) });

  it("keeps the newest whole messages that fit, oldest first", () => {
    expect(splitRecent([m(1, 5), m(2, 5), m(3, 5)], 10)).toEqual({
      recent: [m(2, 5), m(3, 5)],
      older: [m(1, 5)],
    });
  });

  it("stops at the first message that does not fit, even if an older one would", () => {
    expect(splitRecent([m(1, 1), m(2, 9), m(3, 5)], 10)).toEqual({
      recent: [m(3, 5)],
      older: [m(1, 1), m(2, 9)],
    });
  });

  it("always keeps the newest", () => {
    expect(splitRecent([m(1, 1), m(2, 50)], 10).recent).toEqual([m(2, 50)]);
    expect(splitRecent([], 10)).toEqual({ recent: [], older: [] });
  });
});

describe("stripUserWords", () => {
  it("removes the block withUserWords appended, and nothing else", () => {
    const summary = "[Session Goal]\n- ship it\n\n---\n\nUse `vcc_recall` ...";
    const block = userWordsBlock({
      authored: [{ entryId: 2, text: "Never push on Fridays." }],
      taskEntryId: undefined,
    });
    expect(stripUserWords(withUserWords(summary, block))).toBe(summary);
    expect(stripUserWords(summary)).toBe(summary);
    expect(withUserWords(summary, "")).toBe(summary);
  });
});
