import { describe, expect, it } from "vitest";
import { JOURNAL_TEXT_MAX, JournalEntrySchema } from "../journal";

const base = { id: "e1", rootId: "r1", nodeId: "n1", at: 1 };

describe("JournalEntrySchema", () => {
  it("parses each entry type", () => {
    const entries = [
      {
        ...base,
        type: "note",
        note: {
          summary: "Built the queue",
          filesChanged: ["a.ts"],
          filesOutsideOwns: [],
          contracts: [{ name: "run", path: "a.ts", signature: "run(job)", version: 1 }],
          decisions: [{ decision: "p-queue", reason: "proven" }],
          gaps: [],
          verify: "pnpm test a.test.ts",
        },
      },
      { ...base, type: "decision", decision: "d", reason: "r" },
      { ...base, type: "contract", contract: { name: "n", path: "p", signature: "s", version: 2 } },
      { ...base, type: "commit", sha: "abc1234", files: ["a.ts"], summary: "s" },
      { ...base, type: "failure", command: "pnpm test", head: "1 failed" },
      { ...base, type: "question", askId: "a1", kind: "code", to: { kind: "parent" }, text: "?" },
      { ...base, type: "answer", askId: "a1", text: "yes", source: "decision:1" },
      { ...base, type: "send", to: { kind: "node", nodeId: "n2" }, text: "fyi" },
      { ...base, type: "owner-notice", path: "a.ts", ownerId: "n2", text: "edited" },
      {
        rootId: "r1",
        id: "x1",
        at: 1,
        type: "cross-tree",
        otherRootId: "r2",
        paths: [],
        text: "t",
      },
    ];
    for (const entry of entries) expect(JournalEntrySchema.parse(entry)).toEqual(entry);
  });

  it("caps free text", () => {
    const entry = {
      ...base,
      type: "decision",
      decision: "x".repeat(JOURNAL_TEXT_MAX + 1),
      reason: "r",
    };
    expect(JournalEntrySchema.safeParse(entry).success).toBe(false);
  });

  it("refuses unknown fields and unknown types", () => {
    expect(JournalEntrySchema.safeParse({ ...base, type: "chat", text: "hi" }).success).toBe(false);
    expect(
      JournalEntrySchema.safeParse({ ...base, type: "decision", decision: "d", reason: "r", x: 1 })
        .success,
    ).toBe(false);
  });
});
