import { describe, expect, it } from "vitest";
import { memoryNodeEngine, memoryTreeStore } from "./testing/memory-ports";
import { CONTRACT_NODE, describeTreeStore } from "./testing/tree-store-contract";

describeTreeStore("memoryTreeStore", async () => {
  const store = memoryTreeStore();
  store.addNode(CONTRACT_NODE);
  return { store, node: CONTRACT_NODE, sent: async () => store.outbox };
});

describe("memoryNodeEngine", () => {
  it("delivers a request id once", async () => {
    const engine = memoryNodeEngine();
    const delivery = { nodeId: "n1", requestId: "r1", kind: "prompt", text: "hi" } as const;
    await engine.deliver(delivery);
    await engine.deliver(delivery);
    expect(engine.delivered).toEqual([delivery]);
  });
});
