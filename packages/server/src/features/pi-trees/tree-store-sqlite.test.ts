import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { NodeDelivery } from "@/features/engine/ports/node-engine";
import { docKind, type NodeRecord } from "@/features/engine/ports/tree-store";
import { describeTreeStore } from "@/features/engine/ports/testing/tree-store-contract";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { sqliteTreeStore } from "./tree-store-sqlite";
import { TreeRows } from "./tree-rows";

const OutboxRow = z.object({
  node_id: z.string(),
  request_id: z.string(),
  kind: z.enum(["prompt", "steer", "followUp"]),
  payload: z.string(),
});

function outbox(store: Store): NodeDelivery[] {
  return store.db
    .prepare("SELECT node_id, request_id, kind, payload FROM outbox ORDER BY id")
    .all()
    .map((raw) => {
      const row = OutboxRow.parse(raw);
      const { text } = z.object({ text: z.string() }).parse(JSON.parse(row.payload));
      return { nodeId: row.node_id, requestId: row.request_id, kind: row.kind, text };
    });
}

async function makeStore() {
  const store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  const rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
  const created = rows.createTree({
    projectId: "p1",
    engine: "pi",
    title: "Tree",
    root: { role: "feature_head", title: "Root" },
  });
  return { store, rows, root: created.root, trees: sqliteTreeStore({ store, rows, now: () => 1 }) };
}

describeTreeStore("sqliteTreeStore", async () => {
  const { store, root, trees } = await makeStore();
  const node: NodeRecord = {
    id: root.id,
    treeId: root.id,
    parentId: undefined,
    projectId: "p1",
    title: "Root",
    role: "feature_head",
  };
  return { store: trees, node, sent: async () => outbox(store), close: async () => store.close() };
});

describe("sqliteTreeStore", () => {
  let made: Awaited<ReturnType<typeof makeStore>>;
  beforeEach(async () => {
    made = await makeStore();
  });
  afterEach(() => made.store.close());

  it("gives a child its tree's root id and project", async () => {
    const [child] = made.rows.addNodes(made.root.treeId, [
      { parentId: made.root.id, role: "plain_build", title: "Child" },
    ]);
    expect(await made.trees.node(child?.id ?? "")).toEqual({
      id: child?.id,
      treeId: made.root.id,
      parentId: made.root.id,
      projectId: "p1",
      title: "Child",
      role: "plain_build",
    });
  });

  it("lists a tree's members in node order and every project's tree roots as heads", async () => {
    const [a, b] = made.rows.addNodes(made.root.treeId, [
      { parentId: made.root.id, role: "plain_build", title: "A" },
      { parentId: made.root.id, role: "plain_build", title: "B" },
    ]);
    const other = made.rows.createTree({
      projectId: "p1",
      engine: "pi",
      title: "Other",
      root: { role: "feature_head", title: "Other root" },
    });
    made.rows.createTree({
      projectId: "p2",
      engine: "pi",
      title: "Elsewhere",
      root: { role: "feature_head", title: "Elsewhere root" },
    });

    const members = await made.trees.members(made.root.id);
    expect(members.map((node) => node.id)).toEqual([made.root.id, a?.id, b?.id]);
    expect(await made.trees.members(a?.id ?? "")).toEqual([]);
    const heads = await made.trees.heads("p1");
    expect(heads.map((node) => node.id)).toEqual([made.root.id, other.root.id]);
  });

  it("runs one body at a time, so a second sees the first's commit", async () => {
    const Count = docKind("test.count", z.int());
    const key = { scope: "s", key: "k" };
    const bump = () =>
      made.trees.transact(async (tx) => {
        const current = (await tx.read(Count, key)) ?? 0;
        await Promise.resolve();
        await tx.put(Count, key, current + 1);
      });
    await Promise.all([bump(), bump(), bump()]);
    expect(await made.trees.read(Count, key)).toBe(3);
  });

  it("replaces a stored row that no longer fits its schema", async () => {
    const Loose = docKind("test.note", z.unknown());
    const Note = docKind("test.note", z.object({ text: z.string() }));
    const key = { scope: "s", key: "k" };
    await made.trees.transact((tx) => tx.put(Loose, key, { text: 3 }));
    await made.trees.transact((tx) => tx.put(Note, key, { text: "ok" }));
    expect(await made.trees.read(Note, key)).toEqual({ text: "ok" });
  });
});
