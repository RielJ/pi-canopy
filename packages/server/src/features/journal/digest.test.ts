import type { JournalEntry } from "@pi-canopy/shared/journal/journal";
import { describe, expect, it } from "vitest";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { concerns, createDigest, type DigestTarget, renderDigest, withDigest } from "./digest";
import type { JournalStore } from "./journal-store";

const target: DigestTarget = {
  nodeId: "me",
  owns: ["src/me"],
  blockers: [{ id: "b", owns: ["src/b"] }],
};

const base = { rootId: "r", at: 1 };

function commit(id: string, nodeId: string, files: string[]): JournalEntry {
  return { ...base, id, nodeId, type: "commit", sha: "abcdef1", files, summary: `commit ${id}` };
}

const note: JournalEntry = {
  ...base,
  id: "note/b",
  nodeId: "b",
  type: "note",
  note: {
    summary: "b is done",
    filesChanged: ["docs/x.md"],
    filesOutsideOwns: [],
    contracts: [],
    decisions: [],
    gaps: [],
    verify: "pnpm test",
  },
};

describe("concerns", () => {
  it("keeps entries that touch the node's or its blockers' owns", () => {
    expect(concerns(commit("1", "other", ["src/me/a.ts"]), target)).toBe(true);
    expect(concerns(commit("2", "other", ["src/b/x.ts"]), target)).toBe(true);
    expect(concerns(commit("3", "other", ["src/meter.ts", "lib/y.ts"]), target)).toBe(false);
  });

  it("never lists the node's own entries", () => {
    expect(concerns(commit("1", "me", ["src/me/a.ts"]), target)).toBe(false);
  });

  it("keeps every decision, blocker notes, notices to the owner and sends to the node", () => {
    const decision: JournalEntry = {
      ...base,
      id: "d",
      nodeId: "other",
      type: "decision",
      decision: "use zod",
      reason: "schemas",
    };
    expect(concerns(decision, target)).toBe(true);
    expect(concerns(note, target)).toBe(true);
    expect(concerns({ ...note, id: "note/c", nodeId: "c" }, target)).toBe(false);
    const notice: JournalEntry = {
      ...base,
      id: "n",
      nodeId: "other",
      type: "owner-notice",
      path: "src/me/a.ts",
      ownerId: "me",
      text: "changed",
    };
    expect(concerns(notice, target)).toBe(true);
    expect(concerns({ ...notice, ownerId: "b" }, target)).toBe(false);
    const send: JournalEntry = {
      ...base,
      id: "s",
      nodeId: "other",
      type: "send",
      to: { kind: "node", nodeId: "me" },
      text: "hi",
    };
    expect(concerns(send, target)).toBe(true);
    expect(concerns({ ...send, to: { kind: "parent" } }, target)).toBe(false);
  });
});

describe("renderDigest", () => {
  const title = (id: string) => `T-${id}`;

  it("is empty when nothing concerns the node", () => {
    const entries = [commit("1", "other", ["lib/y.ts"])];
    expect(renderDigest({ entries, target, nodeTitle: title })).toBe("");
    expect(withDigest("Fix it.", "")).toBe("Fix it.");
  });

  it("lists matching entries oldest first under a header", () => {
    const entries = [commit("1", "other", ["src/me/a.ts"]), note];
    const text = renderDigest({ entries, target, nodeTitle: title });
    expect(text).toBe(
      [
        "[Tree journal since your last turn]",
        "- [commit] T-other: abcdef1 commit 1",
        "- [note] T-b: b is done\nverify: pnpm test",
      ].join("\n"),
    );
    expect(withDigest("Fix it.", text)).toBe(`Fix it.\n\n${text}`);
  });

  it("keeps the newest entries within the cap and counts the rest", () => {
    const entries = Array.from({ length: 50 }, (_, i) =>
      commit(String(i), "other", [`src/me/file-${i}.ts`]),
    );
    const text = renderDigest({ entries, target, nodeTitle: title, maxChars: 300 });
    expect(text.length).toBeLessThanOrEqual(300 + 40);
    expect(text).toContain("commit 49");
    expect(text).not.toContain("commit 0\n");
    expect(text).toMatch(/\n\d+ more: use tree_recall\.$/);
  });
});

function threadDoc(fields: Partial<ThreadDoc>): ThreadDoc {
  return ThreadDocSchema.parse({
    kind: "fork",
    title: "Me",
    rootId: "r",
    parentId: "r",
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "build",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
    ...fields,
  });
}

describe("createDigest", () => {
  it("lists new entries once and moves the cursor", async () => {
    const rows = new Map<string, ThreadDoc>([
      ["me", threadDoc({ createdAt: 0, dependsOn: ["b"] })],
      ["b", threadDoc({ createdAt: 0, title: "B" })],
    ]);
    const entries: JournalEntry[] = [
      { ...commit("1", "other", ["src/me/a.ts"]), at: 5 },
      { ...note, at: 6 },
    ];
    const queries: (number | undefined)[] = [];
    const store: JournalStore = {
      append: async (entry) => ({ appended: true, entry }),
      query: async (query) => {
        queries.push(query.since);
        return entries.filter((entry) => entry.at >= (query.since ?? 0));
      },
    };
    let clock = 10;
    const take = createDigest({
      store: () => store,
      thread: (id) => rows.get(id),
      ownsOf: (id) => (id === "me" ? ["src/me"] : []),
      moveCursor: async (threadId, at) => {
        const row = rows.get(threadId);
        if (row !== undefined) rows.set(threadId, { ...row, digestAt: at });
      },
      now: () => clock,
    });
    const first = await take("me");
    expect(first).toContain("abcdef1 commit 1");
    expect(first).toContain("[note] B: b is done");
    expect(rows.get("me")?.digestAt).toBe(10);
    clock = 20;
    expect(await take("me")).toBe("");
    expect(queries).toEqual([0, 10]);
  });
});
