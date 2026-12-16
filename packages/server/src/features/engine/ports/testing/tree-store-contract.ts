/**
 * The behaviour every {@link TreeStore} must have, as a vitest suite. Each implementation's test
 * calls `describeTreeStore` with a factory that returns a fresh store, the one node it holds, and a
 * way to read back what `send` committed.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { NodeDelivery } from "@/features/engine/ports/node-engine";
import { docKind, type NodeRecord, type TreeStore } from "@/features/engine/ports/tree-store";

const Note = docKind("contract.note", z.object({ text: z.string() }));
const key = { scope: "tree-1", key: "a" };

export const CONTRACT_NODE: NodeRecord = {
  id: "n1",
  treeId: "n1",
  parentId: undefined,
  projectId: "p1",
  title: "Root",
  role: "feature_head",
};

export function describeTreeStore(
  name: string,
  make: () => Promise<{
    readonly store: TreeStore;
    readonly node: NodeRecord;
    readonly sent: () => Promise<readonly NodeDelivery[]>;
    readonly close?: () => Promise<void>;
  }>,
): void {
  async function withStore(
    body: (
      store: TreeStore,
      sent: () => Promise<readonly NodeDelivery[]>,
      delivery: NodeDelivery,
      node: NodeRecord,
    ) => Promise<void>,
  ): Promise<void> {
    const made = await make();
    try {
      await body(
        made.store,
        made.sent,
        { nodeId: made.node.id, requestId: "r1", kind: "prompt", text: "hi" },
        made.node,
      );
    } finally {
      await made.close?.();
    }
  }

  describe(`${name} (TreeStore contract)`, () => {
    it("reads the node it holds and nothing for an unknown id", () =>
      withStore(async (store, _sent, _delivery, node) => {
        expect(await store.node(node.id)).toEqual(node);
        expect(await store.node("missing")).toBeUndefined();
      }));

    it("commits puts and sends together, and reads its own writes inside", () =>
      withStore(async (store, sent, delivery) => {
        const inside = await store.transact(async (tx) => {
          await tx.put(Note, key, { text: "one" });
          await tx.send(delivery);
          return tx.read(Note, key);
        });
        expect(inside).toEqual({ text: "one" });
        expect(await store.read(Note, key)).toEqual({ text: "one" });
        expect(await sent()).toEqual([delivery]);
      }));

    it("keeps nothing from a transaction that throws", () =>
      withStore(async (store, sent, delivery) => {
        await expect(
          store.transact(async (tx) => {
            await tx.put(Note, key, { text: "lost" });
            await tx.send(delivery);
            throw new Error("boom");
          }),
        ).rejects.toThrow("boom");
        expect(await store.read(Note, key)).toBeUndefined();
        expect(await sent()).toEqual([]);
      }));

    it("removes a document", () =>
      withStore(async (store) => {
        await store.transact((tx) => tx.put(Note, key, { text: "one" }));
        await store.transact((tx) => tx.remove(Note, key));
        expect(await store.read(Note, key)).toBeUndefined();
      }));

    it("lists a scope's documents by key, its own writes included inside a transaction", () =>
      withStore(async (store) => {
        await store.transact(async (tx) => {
          await tx.put(Note, { scope: "tree-1", key: "b" }, { text: "two" });
          await tx.put(Note, { scope: "tree-2", key: "a" }, { text: "other tree" });
        });
        const inside = await store.transact(async (tx) => {
          await tx.put(Note, key, { text: "one" });
          await tx.remove(Note, { scope: "tree-1", key: "b" });
          await tx.put(Note, { scope: "tree-1", key: "c" }, { text: "three" });
          return tx.list(Note, "tree-1");
        });
        const expected = [
          { key: "a", value: { text: "one" } },
          { key: "c", value: { text: "three" } },
        ];
        expect(inside).toEqual(expected);
        expect(await store.list(Note, "tree-1")).toEqual(expected);
        expect(await store.list(Note, "tree-3")).toEqual([]);
      }));

    it("lists the node among its tree's members and its project's heads", () =>
      withStore(async (store, _sent, _delivery, node) => {
        expect(await store.members(node.treeId)).toEqual([node]);
        expect(await store.heads(node.projectId ?? "")).toEqual([node]);
        expect(await store.members("missing")).toEqual([]);
        expect(await store.heads("other-project")).toEqual([]);
      }));

    it("adds nodes that commit with the transaction's sends and are readable inside it", () =>
      withStore(async (store, sent, delivery, node) => {
        const [child, grandchild] = await store.transact(async (tx) => {
          const a = await tx.addNode({ parentId: node.id, role: "sub_head", title: "A" });
          const b = await tx.addNode({ parentId: a.id, role: "plain_build", title: "B" });
          expect(await tx.node(b.id)).toEqual(b);
          expect((await tx.members(node.treeId)).map((each) => each.id)).toEqual([
            node.id,
            a.id,
            b.id,
          ]);
          await tx.send({ ...delivery, nodeId: b.id });
          return [a, b];
        });
        expect(child).toMatchObject({
          treeId: node.treeId,
          parentId: node.id,
          projectId: node.projectId,
          title: "A",
          role: "sub_head",
        });
        expect(grandchild?.parentId).toBe(child?.id);
        expect(await store.node(grandchild?.id ?? "")).toEqual(grandchild);
        expect((await store.members(node.treeId)).map((each) => each.title)).toEqual([
          node.title,
          "A",
          "B",
        ]);
        expect((await sent()).map((each) => each.nodeId)).toEqual([grandchild?.id]);
      }));

    it("keeps no node from a transaction that throws, and refuses an unknown parent", () =>
      withStore(async (store, _sent, _delivery, node) => {
        await expect(
          store.transact(async (tx) => {
            await tx.addNode({ parentId: node.id, role: "plain_build", title: "Gone" });
            throw new Error("boom");
          }),
        ).rejects.toThrow("boom");
        expect(await store.members(node.treeId)).toEqual([node]);
        await expect(
          store.transact((tx) => tx.addNode({ parentId: "missing", role: "helper", title: "x" })),
        ).rejects.toThrow("no node missing");
      }));

    it("moves and renames nodes in the transaction, committed and staged ones alike", () =>
      withStore(async (store, _sent, _delivery, node) => {
        const [a, b] = await store.transact(async (tx) => [
          await tx.addNode({ parentId: node.id, role: "sub_head", title: "A" }),
          await tx.addNode({ parentId: node.id, role: "plain_build", title: "B" }),
        ]);
        if (a === undefined || b === undefined) throw new Error("nodes not added");
        const staged = await store.transact(async (tx) => {
          const moved = await tx.updateNode(b.id, { parentId: a.id });
          expect(moved).toEqual({ ...b, parentId: a.id });
          expect(await tx.node(b.id)).toEqual(moved);
          await tx.updateNode(a.id, { title: "A2" });
          expect((await tx.members(node.treeId)).map((each) => each.title)).toEqual([
            node.title,
            "A2",
            "B",
          ]);
          const c = await tx.addNode({ parentId: node.id, role: "helper", title: "C" });
          return tx.updateNode(c.id, { parentId: b.id, title: "C2" });
        });
        expect(await store.node(b.id)).toEqual({ ...b, parentId: a.id });
        expect(await store.node(a.id)).toEqual({ ...a, title: "A2" });
        expect(await store.node(staged.id)).toEqual(staged);
        expect(staged).toMatchObject({ parentId: b.id, title: "C2" });
      }));

    it("refuses a move of the root, under the node itself or below it, or to an unknown parent", () =>
      withStore(async (store, _sent, _delivery, node) => {
        const a = await store.transact((tx) =>
          tx.addNode({ parentId: node.id, role: "sub_head", title: "A" }),
        );
        const b = await store.transact((tx) =>
          tx.addNode({ parentId: a.id, role: "plain_build", title: "B" }),
        );
        const move = (id: string, parentId: string) =>
          store.transact((tx) => tx.updateNode(id, { parentId }));
        await expect(move(node.id, a.id)).rejects.toThrow("is a tree's root");
        await expect(move(a.id, a.id)).rejects.toThrow("or below it");
        await expect(move(a.id, b.id)).rejects.toThrow("or below it");
        await expect(move(a.id, "missing")).rejects.toThrow("no node missing");
        await expect(move("missing", a.id)).rejects.toThrow("no node missing");
        await expect(
          store.transact(async (tx) => {
            await tx.updateNode(b.id, { parentId: node.id, title: "Gone" });
            throw new Error("boom");
          }),
        ).rejects.toThrow("boom");
        expect(await store.node(b.id)).toEqual(b);
      }));

    it("throws on a read whose stored value fails the kind's schema", () =>
      withStore(async (store) => {
        const Loose = docKind("contract.note", z.unknown());
        await store.transact((tx) => tx.put(Loose, key, { text: 3 }));
        await expect(store.read(Note, key)).rejects.toBeInstanceOf(z.ZodError);
      }));
  });
}
