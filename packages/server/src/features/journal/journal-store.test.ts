import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, type Harness } from "@earendil-works/pi-durable";
import type { JournalEntry } from "@pi-canopy/shared/journal/journal";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { createJournalStore, type JournalStore } from "./journal-store";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let harness: Harness;
let store: JournalStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-journal-"));
  const provider = createScriptedProvider();
  const opened = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: { models: provider.models, registry: createRegistry() },
    context: ctx,
  });
  harness = opened.harness;
  store = createJournalStore({ harness, storage: opened.storage, context: ctx });
});

afterEach(async () => {
  await harness.close(ctx);
  await rm(dir, { recursive: true, force: true });
});

type CommitEntry = Extract<JournalEntry, { type: "commit" }>;

function commit(rootId: string, sha: string, at: number, nodeId = "n1"): CommitEntry {
  return {
    id: `commit:${sha}`,
    rootId,
    nodeId,
    at,
    type: "commit",
    sha,
    files: ["src/a.ts"],
    summary: `landed ${sha}`,
  };
}

describe("journal store", () => {
  it("appends entries and reads them back oldest first", async () => {
    await store.append(commit("r1", "bbbbbbb", 20));
    await store.append(commit("r1", "aaaaaaa", 10));
    const entries = await store.query({ rootId: "r1" });
    expect(entries.map((entry) => entry.id)).toEqual(["commit:aaaaaaa", "commit:bbbbbbb"]);
  });

  it("keeps the first value when an id is appended twice", async () => {
    const first = await store.append(commit("r1", "aaaaaaa", 10));
    const again = await store.append({ ...commit("r1", "aaaaaaa", 99), summary: "changed" });
    expect(first.appended).toBe(true);
    expect(again).toMatchObject({ appended: false, entry: { at: 10, summary: "landed aaaaaaa" } });
    expect(await store.query({ rootId: "r1" })).toHaveLength(1);
  });

  it("reads only the asked root, even when one root id prefixes another", async () => {
    await store.append(commit("1", "aaaaaaa", 10));
    await store.append(commit("12", "bbbbbbb", 10));
    expect((await store.query({ rootId: "1" })).map((entry) => entry.rootId)).toEqual(["1"]);
  });

  it("filters by node, type and time", async () => {
    await store.append(commit("r1", "aaaaaaa", 10, "n1"));
    await store.append(commit("r1", "bbbbbbb", 30, "n2"));
    await store.append({
      id: "decision:1",
      rootId: "r1",
      nodeId: "n1",
      at: 40,
      type: "decision",
      decision: "Use p-queue",
      reason: "It is proven",
    });
    const ids = async (query: Parameters<JournalStore["query"]>[0]) =>
      (await store.query(query)).map((entry) => entry.id);
    expect(await ids({ rootId: "r1", nodeIds: ["n1"] })).toEqual(["commit:aaaaaaa", "decision:1"]);
    expect(await ids({ rootId: "r1", types: ["decision"] })).toEqual(["decision:1"]);
    expect(await ids({ rootId: "r1", since: 30 })).toEqual(["commit:bbbbbbb", "decision:1"]);
  });

  it("refuses an entry the schema refuses, and stores nothing", async () => {
    const tooLong = { ...commit("r1", "aaaaaaa", 10), summary: "x".repeat(401) };
    await expect(store.append(tooLong)).rejects.toThrow(/400/);
    expect(await store.query({ rootId: "r1" })).toEqual([]);
  });
});
