import { beforeEach, describe, expect, it } from "vitest";
import {
  memoryTreeStore,
  type MemoryTreeStore,
} from "@/features/engine/ports/testing/memory-ports";
import { AskDocs, treeDoc } from "@/features/journal/node-messages/node-message-docs";
import { childKey, type PiChild, PiChildDocs } from "./children";
import { settleWhenQuiet } from "./settle";

const node = (id: string, parentId: string | undefined) => ({
  id,
  treeId: "h",
  parentId,
  projectId: "p1",
  title: id,
  role: parentId === undefined ? ("feature_head" as const) : ("feature_build" as const),
});

const child = (
  parentId: string,
  state: PiChild["state"],
  order: number,
  dependsOn: string[] = [],
): PiChild => ({ parentId, title: "x", brief: "x", dependsOn, state, order });

describe("settleWhenQuiet", () => {
  let store: MemoryTreeStore;
  let pending: Set<string>;
  const settle = (nodeId: string) =>
    settleWhenQuiet({ store, nodeId, hasPendingDelivery: (id) => pending.has(id) });
  const state = async (id: string) => (await store.read(PiChildDocs, childKey("h", id)))?.state;

  beforeEach(async () => {
    store = memoryTreeStore();
    pending = new Set();
    store.addNode(node("h", undefined));
    store.addNode(node("a", "h"));
    store.addNode(node("b", "h"));
    store.addNode(node("a1", "a"));
    await store.transact(async (tx) => {
      await tx.put(PiChildDocs, childKey("h", "a"), child("h", "started", 0));
      await tx.put(PiChildDocs, childKey("h", "b"), child("h", "waiting", 1, ["a"]));
    });
  });

  it("marks a quiet child done and starts the child that waited on it", async () => {
    expect(await settle("a")).toEqual({ kind: "settled", started: ["b"] });
    expect(await state("a")).toBe("done");
    expect(await state("b")).toBe("started");
    expect(store.outbox.map((row) => row.nodeId)).toEqual(["b"]);
  });

  it("holds a child while a message to it waits in the outbox", async () => {
    pending.add("a");
    expect(await settle("a")).toEqual({ kind: "held", by: "delivery" });
    expect(await state("a")).toBe("started");
    expect(await state("b")).toBe("waiting");
  });

  it("holds a child while an ask it sent is unanswered, and settles it once answered", async () => {
    const ask = { askId: "k1", from: "a", to: "b", question: "q?", at: 1 };
    await store.transact((tx) => tx.put(AskDocs, treeDoc("h", "k1"), ask));
    expect(await settle("a")).toEqual({ kind: "held", by: "ask" });

    await store.transact((tx) =>
      tx.put(AskDocs, treeDoc("h", "k1"), { ...ask, answer: { text: "y", by: "b", at: 2 } }),
    );
    expect((await settle("a")).kind).toBe("settled");
  });

  it("holds a sub-head while one of its own children is unsettled", async () => {
    await store.transact((tx) =>
      tx.put(PiChildDocs, childKey("h", "a1"), child("a", "started", 2)),
    );
    expect(await settle("a")).toEqual({ kind: "held", by: "children" });

    await store.transact((tx) => tx.put(PiChildDocs, childKey("h", "a1"), child("a", "done", 2)));
    expect((await settle("a")).kind).toBe("settled");
  });

  it("leaves a HEAD, a waiting child and a settled child alone", async () => {
    expect(await settle("h")).toEqual({ kind: "not-started" });
    expect(await settle("b")).toEqual({ kind: "not-started" });
    await settle("a");
    expect(await settle("a")).toEqual({ kind: "not-started" });
    expect(store.outbox).toHaveLength(1);
  });

  it("lands a quiet child before it settles, and a landing that holds keeps it started", async () => {
    const landed: string[] = [];
    const withLanding = (answer: "go" | "hold") =>
      settleWhenQuiet({
        store,
        nodeId: "a",
        hasPendingDelivery: (id) => pending.has(id),
        land: (id) => {
          landed.push(id);
          return Promise.resolve(answer);
        },
      });

    pending.add("a");
    expect(await withLanding("go")).toEqual({ kind: "held", by: "delivery" });
    expect(landed).toEqual([]);
    pending.clear();

    expect(await withLanding("hold")).toEqual({ kind: "held", by: "landing" });
    expect(await state("a")).toBe("started");
    expect(await withLanding("go")).toEqual({ kind: "settled", started: ["b"] });
    expect(landed).toEqual(["a", "a"]);
  });
});
