import { describe, expect, it } from "vitest";
import {
  type AuthoredMessage,
  authoredMessages,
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
    expect(userWordsBlock({ authored, taskEntryId: 1 })).toBe(
      "Standing rules the user set earlier in this session, quoted verbatim. The messages they " +
        "came from were compacted away, so they are not in the summary above. They still apply. " +
        "When two conflict, the later one (lower in the list) wins.\n\n" +
        "## Standing rules (user's words, verbatim)\n- Never push on Fridays.\n",
    );
    expect(userWordsBlock({ authored, taskEntryId: undefined })).toContain(
      "- Always use tabs.\n- Never push on Fridays.\n",
    );
  });

  it("is empty when no message states a rule", () => {
    expect(userWordsBlock({ authored: [{ entryId: 2, text: "ok" }], taskEntryId: 1 })).toBe("");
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
