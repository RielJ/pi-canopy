import { describe, expect, it } from "vitest";
import { memoryTreeStore } from "@/features/engine/ports/testing/memory-ports";
import { IN_MEMORY, openStore } from "@/features/store/open-store";
import { TreeRows } from "../tree-rows";
import { createPiDriverTrees } from "./pi-driver-trees";

async function setup() {
  const db = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  const rows = new TreeRows(db, { legacyMaxTreeId: () => 0, now: () => 5 });
  const tree = (title: string) =>
    rows.createTree({
      projectId: "p1",
      engine: "pi",
      title,
      root: { role: "feature_head", title, cwd: "/repo" },
    });
  const search = tree("Search");
  const billing = tree("Billing");
  const other = tree("Other driver");
  const [child] = rows.addNodes(search.tree.id, [
    { parentId: search.root.id, role: "feature_build", title: "Index", cwd: "/repo" },
  ]);
  if (child === undefined) throw new Error("child not added");
  const drivers = new Map<string, string>([
    [search.root.id, "77"],
    [billing.root.id, "77"],
    [other.root.id, "88"],
  ]);
  const store = memoryTreeStore();
  const trees = createPiDriverTrees({
    rows,
    store,
    readers: {
      driverOf: (rootId) => drivers.get(rootId),
      merged: (rootId) => rootId === billing.root.id,
      closed: () => false,
    },
  });
  return { rows, store, trees, search, billing, other, child };
}

describe("createPiDriverTrees", () => {
  it("lists a driver's HEADs oldest first, with how each ended", async () => {
    const { trees, search, billing } = await setup();

    expect(trees.headsOf("77")).toEqual([
      { id: search.root.id, title: "Search" },
      { id: billing.root.id, title: "Billing", ended: "merged" },
    ]);
    expect(trees.headsOf("99")).toEqual([]);
  });

  it("finds a HEAD with a driver, and nothing for a child or a tree without one", async () => {
    const { rows, trees, search, child } = await setup();
    const lone = rows.createTree({
      projectId: "p1",
      engine: "pi",
      title: "Lone",
      root: { role: "plain_root", title: "Lone", cwd: "/repo" },
    });

    expect(trees.head(search.root.id)).toEqual({
      id: search.root.id,
      title: "Search",
      driverId: "77",
    });
    expect(trees.head(child.id)).toBeUndefined();
    expect(trees.head(lone.root.id)).toBeUndefined();
    expect(trees.head("42")).toBeUndefined();
  });

  it("delivers a driver's message as a prompt that steers a running HEAD", async () => {
    const { store, trees, search } = await setup();

    await trees.deliver({ headId: search.root.id, requestId: "node-send:e1", text: "Go on." });

    expect(store.outbox).toEqual([
      {
        nodeId: search.root.id,
        requestId: "node-send:e1",
        kind: "prompt",
        text: "Go on.",
        whenBusy: "steer",
      },
    ]);
  });
});
