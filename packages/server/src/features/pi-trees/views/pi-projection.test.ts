import { describe, expect, it } from "vitest";
import { IN_MEMORY, openStore } from "@/features/store/open-store";
import { TreeRows } from "../tree-rows";
import { buildPiGraph, piProjectOf } from "./pi-projection";

async function rowsWithTree() {
  const store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  const rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 5 });
  const { tree, root } = rows.createTree({
    projectId: "p1",
    engine: "pi",
    title: "Faster search",
    root: { role: "feature_head", title: "Faster search", cwd: "/repo" },
  });
  const [build, discuss] = rows.addNodes(tree.id, [
    { parentId: root.id, role: "feature_build", title: "Index", cwd: "/repo" },
    { parentId: root.id, role: "helper", title: "Ask" },
  ]);
  if (build === undefined || discuss === undefined) throw new Error("nodes not added");
  return { store, rows, tree, root, build, discuss };
}

describe("buildPiGraph", () => {
  it("draws each pi tree from its rows: HEAD as the root, numbers, modes and parent edges", async () => {
    const { rows, root, build, discuss } = await rowsWithTree();
    rows.setStatus(build.id, "running");
    rows.setSession(discuss.id, { sessionFile: "/s/x.jsonl", hostId: "h1" });

    const graph = buildPiGraph(rows);

    expect(graph.nodes.get(root.id)).toMatchObject({
      id: root.id,
      number: 1,
      rootId: root.id,
      parentId: null,
      kind: "head",
      label: "HEAD",
      mode: "discuss",
      status: { kind: "idle" },
      lifecycle: "active",
    });
    expect(graph.nodes.get(build.id)).toMatchObject({
      number: 2,
      rootId: root.id,
      parentId: root.id,
      kind: "fork",
      label: "DRAFT",
      mode: "build",
      status: { kind: "building" },
    });
    expect(graph.nodes.get(discuss.id)).toMatchObject({ number: 3, label: "THREAD" });
    expect([...graph.edges.keys()].sort()).toEqual(
      [`parent:${root.id}:${build.id}`, `parent:${root.id}:${discuss.id}`].sort(),
    );
  });

  it("shows an interrupted node as failed", async () => {
    const { rows, build } = await rowsWithTree();
    rows.setStatus(build.id, "interrupted");
    expect(buildPiGraph(rows).nodes.get(build.id)?.status).toEqual({
      kind: "failed",
      reason: "interrupted",
    });
  });

  it("names a pi tree's project by its root id, and nothing for other ids", async () => {
    const { rows, root, build } = await rowsWithTree();
    expect(piProjectOf(rows, root.id)).toBe("p1");
    expect(piProjectOf(rows, "17")).toBeUndefined();
    // Any node finds its tree; the graph only asks with root ids.
    expect(piProjectOf(rows, build.id)).toBe("p1");
  });
});
