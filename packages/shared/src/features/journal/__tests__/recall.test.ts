import { describe, expect, it } from "vitest";
import type { JournalEntry } from "../journal";
import { formatEntry, matchEntries, TREE_RECALL_MAX, TreeRecallArgsSchema } from "../recall";

const decision = (id: string, at: number, text: string): JournalEntry => ({
  id,
  rootId: "r",
  nodeId: "n1",
  at,
  type: "decision",
  decision: text,
  reason: "it is simpler",
});

const commit: JournalEntry = {
  id: "commit:abc1234",
  rootId: "r",
  nodeId: "n2",
  at: 5,
  type: "commit",
  sha: "abc1234",
  files: ["packages/web/src/features/chat/composer.tsx"],
  summary: "Add the composer",
};

describe("matchEntries", () => {
  it("needs every query word, in any case", () => {
    const entries = [decision("a", 1, "Use Zustand for the store"), decision("b", 2, "Use Redux")];
    const found = matchEntries(entries, { query: "zustand STORE" });
    expect(found.entries.map((e) => e.id)).toEqual(["a"]);
  });

  it("filters by kind and by path prefix", () => {
    const entries = [decision("a", 1, "chat layout"), commit];
    expect(matchEntries(entries, { query: "", kinds: ["commit"] }).entries).toEqual([commit]);
    expect(
      matchEntries(entries, { query: "", paths: ["packages/web/src/features/chat"] }).entries,
    ).toEqual([commit]);
    // A prefix matches whole folder names only.
    expect(
      matchEntries(entries, { query: "", paths: ["packages/web/src/features/ch"] }).total,
    ).toBe(0);
  });

  it("matches words in an entry's paths", () => {
    expect(matchEntries([commit], { query: "composer.tsx" }).total).toBe(1);
  });

  it("returns the newest entries first, capped, with the full count", () => {
    const entries = Array.from({ length: TREE_RECALL_MAX + 5 }, (_, i) =>
      decision(`d${i}`, i, `choice ${i}`),
    );
    const found = matchEntries(entries, { query: "choice" });
    expect(found.total).toBe(TREE_RECALL_MAX + 5);
    expect(found.entries).toHaveLength(TREE_RECALL_MAX);
    expect(found.entries[0]?.id).toBe(`d${TREE_RECALL_MAX + 4}`);
  });
});

describe("TreeRecallArgsSchema", () => {
  it("refuses an unknown kind", () => {
    expect(TreeRecallArgsSchema.safeParse({ query: "x", kinds: ["chat"] }).success).toBe(false);
  });
});

describe("formatEntry", () => {
  it("names the node and the entry type", () => {
    expect(formatEntry(decision("a", 1, "Use Zustand"), () => "Store")).toBe(
      "[decision] Store: Use Zustand, because it is simpler",
    );
  });
});
