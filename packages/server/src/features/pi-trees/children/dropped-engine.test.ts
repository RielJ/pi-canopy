import { beforeEach, describe, expect, it } from "vitest";
import {
  type MemoryNodeEngine,
  memoryNodeEngine,
  memoryTreeStore,
  type MemoryTreeStore,
} from "@/features/engine/ports/testing/memory-ports";
import type { NodeEngine } from "@/features/engine/ports/node-engine";
import { childKey, type PiChild, PiChildDocs } from "./children";
import { droppedAwareEngine } from "./dropped-engine";

const node = (id: string) => ({
  id,
  treeId: "h",
  parentId: id === "h" ? undefined : "h",
  projectId: "p1",
  title: id,
  role: id === "h" ? ("feature_head" as const) : ("feature_build" as const),
});

const childDoc = (state: PiChild["state"]): PiChild => ({
  parentId: "h",
  title: "x",
  brief: "x",
  dependsOn: [],
  state,
  order: 0,
});

describe("droppedAwareEngine", () => {
  let store: MemoryTreeStore;
  let inner: MemoryNodeEngine;
  let engine: NodeEngine;
  let withdrawn: string[];
  let skipped: string[];

  beforeEach(async () => {
    store = memoryTreeStore();
    inner = memoryNodeEngine();
    withdrawn = [];
    skipped = [];
    for (const id of ["h", "live", "gone"]) store.addNode(node(id));
    await store.transact(async (tx) => {
      await tx.put(PiChildDocs, childKey("h", "live"), childDoc("started"));
      await tx.put(PiChildDocs, childKey("h", "gone"), childDoc("dropped"));
    });
    engine = droppedAwareEngine({
      engine: inner,
      reader: store,
      withdrawCards: (nodeId) => withdrawn.push(nodeId),
      onSkip: (_nodeId, requestId) => skipped.push(requestId),
    });
  });

  it("swallows a delivery to a dropped node and passes the rest on", async () => {
    await engine.deliver({ nodeId: "gone", requestId: "r1", kind: "prompt", text: "hi" });
    await engine.deliver({ nodeId: "live", requestId: "r2", kind: "prompt", text: "hi" });
    await engine.deliver({ nodeId: "h", requestId: "r3", kind: "prompt", text: "hi" });
    expect(inner.delivered.map((sent) => sent.requestId)).toEqual(["r2", "r3"]);
    expect(skipped).toEqual(["r1"]);
  });

  it("withdraws a dropped node's cards when it stops, and leaves a live node's alone", async () => {
    inner.setState("gone", "running");
    inner.setState("live", "running");
    await engine.abort("gone");
    await engine.abort("live");
    expect(inner.aborted).toEqual(["gone", "live"]);
    expect(withdrawn).toEqual(["gone"]);
  });

  it("swallows deliveries to any node of a closed tree", async () => {
    const frozenEngine = droppedAwareEngine({
      engine: inner,
      reader: store,
      withdrawCards: (nodeId) => withdrawn.push(nodeId),
      onSkip: (_nodeId, requestId) => skipped.push(requestId),
      frozen: (nodeId) => nodeId === "h",
    });
    await frozenEngine.deliver({ nodeId: "h", requestId: "r5", kind: "prompt", text: "hi" });
    await frozenEngine.deliver({ nodeId: "live", requestId: "r6", kind: "prompt", text: "hi" });
    expect(inner.delivered.map((sent) => sent.requestId)).toEqual(["r6"]);
    expect(skipped).toEqual(["r5"]);
  });

  it("passes deliveries for an unknown node on, so the outbox can give up on them", async () => {
    await engine.deliver({ nodeId: "nobody", requestId: "r4", kind: "prompt", text: "hi" });
    expect(inner.delivered.map((sent) => sent.requestId)).toEqual(["r4"]);
  });
});
