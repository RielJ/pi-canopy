import { rm } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { TREE_RECALL_MAX } from "@pi-canopy/shared/journal/recall";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "@/features/build/testing/git-fixture";
import {
  openToolHarness,
  resultText,
  type ToolHarness,
} from "@/features/runs/tools/testing/tool-harness";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { createJournalStore, type JournalStore } from "./journal-store";
import { createRecordDecisionTool, createTreeRecallTool } from "./journal-tools";

const ctx = BACKGROUND_CONTEXT;

let dir: string | undefined;
let h: ToolHarness | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

function threadDoc(title: string): ThreadDoc {
  return ThreadDocSchema.parse({
    kind: "fork",
    title,
    rootId: "1",
    parentId: "1",
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
  });
}

async function setUp(options: { readonly node?: boolean; readonly ready?: boolean } = {}) {
  dir = await tempDir("journal-tools-");
  let store: JournalStore | undefined;
  h = await openToolHarness({
    dir,
    tools: [createRecordDecisionTool(), createTreeRecallTool(() => store)],
  });
  const harness = h.harness;
  if (options.ready !== false) {
    store = createJournalStore({ harness, storage: h.storage, context: ctx });
  }
  const threadId = String(h.conversation.id);
  if (options.node !== false) {
    await harness.commit(async (tx) => {
      await tx.doc(ThreadDocs, threadId, threadDoc("Store"));
      await tx.doc(ThreadDocs, "other", threadDoc("Parser"));
    }, ctx);
  }
  return { h, threadId, store };
}

describe("record_decision", () => {
  it("appends a decision entry for the node's tree", async () => {
    const { h, threadId, store } = await setUp();
    const result = await h.call("record_decision", { decision: "Use Zustand", reason: "small" });
    expect(result.isError).toBe(false);
    const entries = await store?.query({ rootId: "1" });
    expect(entries).toMatchObject([
      { type: "decision", nodeId: threadId, decision: "Use Zustand", reason: "small" },
    ]);
  });

  it("refuses outside a tree", async () => {
    const { h } = await setUp({ node: false });
    const result = await h.call("record_decision", { decision: "x", reason: "y" });
    expect(result.isError).toBe(true);
  });
});

describe("tree_recall", () => {
  it("finds another node's entry and names that node", async () => {
    const { h, store } = await setUp();
    await store?.append({
      id: "d-other",
      rootId: "1",
      nodeId: "other",
      at: 1,
      type: "decision",
      decision: "Parse with a Pratt parser",
      reason: "precedence",
    });
    await store?.append({
      id: "d-elsewhere",
      rootId: "2",
      nodeId: "other",
      at: 1,
      type: "decision",
      decision: "Pratt in another tree",
      reason: "unrelated",
    });
    const result = await h.call("tree_recall", { query: "pratt" });
    expect(resultText(result)).toBe(
      "[decision] Parser: Parse with a Pratt parser, because precedence",
    );
  });

  it("caps the result and says how many it left out", async () => {
    const { h, store } = await setUp();
    for (let i = 0; i < TREE_RECALL_MAX + 3; i += 1) {
      await store?.append({
        id: `d${i}`,
        rootId: "1",
        at: i,
        type: "decision",
        decision: `choice ${i}`,
        reason: "r",
      });
    }
    const text = resultText(await h.call("tree_recall", { query: "choice" }));
    expect(text.split("\n")).toHaveLength(TREE_RECALL_MAX + 1);
    expect(text).toContain("3 older matches not shown");
  });

  it("says so when nothing matches, and refuses bad args", async () => {
    const { h } = await setUp();
    expect(resultText(await h.call("tree_recall", { query: "nothing" }))).toBe(
      "No journal entries match.",
    );
    expect((await h.call("tree_recall", { query: "x", kinds: ["chat"] })).isError).toBe(true);
  });

  it("fails softly before the store is ready", async () => {
    const { h } = await setUp({ ready: false });
    expect((await h.call("tree_recall", { query: "x" })).isError).toBe(true);
  });
});
