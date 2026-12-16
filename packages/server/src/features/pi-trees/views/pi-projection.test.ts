import { describe, expect, it } from "vitest";
import { IN_MEMORY, openStore } from "@/features/store/open-store";
import type { PiChild } from "../children/children";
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

  it("shows a node with an open card as needing you, with its approval cards", async () => {
    const { rows, build } = await rowsWithTree();
    rows.setStatus(build.id, "waiting");
    const approval = {
      callId: "c1",
      tool: "write",
      reason: "outside the worktree",
      detail: "/tmp/x",
      taskId: 4,
    };
    const graph = buildPiGraph(rows, {
      cards: {
        needsYou: (id) => (id === build.id ? "approval" : undefined),
        pendingApprovals: (id) => (id === build.id ? [approval] : []),
      },
    });
    expect(graph.nodes.get(build.id)).toMatchObject({
      status: { kind: "needs_you", cause: "approval" },
      approvals: [approval],
    });
    expect(buildPiGraph(rows).nodes.get(build.id)?.approvals).toBeUndefined();
  });

  it("puts a node's live background runs on its card", async () => {
    const { rows, root, build } = await rowsWithTree();
    const badge = { runId: "plan-1", kind: "plan", finished: 1, total: 4 };

    const graph = buildPiGraph(rows, {
      backgroundRuns: (id) => (id === root.id ? [badge] : undefined),
    });

    expect(graph.nodes.get(root.id)?.backgroundRuns).toEqual([badge]);
    expect(graph.nodes.get(build.id)).not.toHaveProperty("backgroundRuns");
  });

  it("draws dependencies from child documents; unblocks counts direct dependents only", async () => {
    const { rows, tree, root } = await rowsWithTree();
    const [a, b, c, q] = rows.addNodes(tree.id, [
      { parentId: root.id, role: "feature_build", title: "A" },
      { parentId: root.id, role: "feature_build", title: "B" },
      { parentId: root.id, role: "feature_build", title: "C" },
      { parentId: root.id, role: "feature_build", title: "Q" },
    ]);
    if (!a || !b || !c || !q) throw new Error("nodes not added");
    const doc = (node: { id: string; title: string }, order: number, extra: Partial<PiChild>) => ({
      key: node.id,
      value: {
        parentId: root.id,
        title: node.title,
        brief: "x",
        dependsOn: [],
        state: "waiting" as const,
        order,
        ...extra,
      },
    });
    // A runs; B waits on A; C waits on B; Q is ready but the wave is full.
    const children = [
      doc(a, 0, { state: "started" }),
      doc(b, 1, { dependsOn: [a.id] }),
      doc(c, 2, { dependsOn: [b.id] }),
      doc(q, 3, {}),
    ];

    const graph = buildPiGraph(rows, {
      children: (treeId) => (treeId === root.id ? children : []),
    });

    expect(graph.nodes.get(a.id)).toMatchObject({ unblocks: 1 });
    expect(graph.nodes.get(a.id)?.waitingOn).toBeUndefined();
    expect(graph.nodes.get(b.id)).toMatchObject({
      unblocks: 1,
      waitingOn: [a.id],
      status: { kind: "waiting_on_sibling" },
    });
    expect(graph.nodes.get(c.id)).toMatchObject({ unblocks: 0, waitingOn: [b.id] });
    expect(graph.nodes.get(q.id)?.status).toEqual({ kind: "queued", position: 1 });
    expect([...graph.edges.keys()].filter((id) => id.startsWith("dependency:")).sort()).toEqual(
      [`dependency:${a.id}:${b.id}`, `dependency:${b.id}:${c.id}`].sort(),
    );

    // Once A is done, B no longer waits and A unblocks nothing; C still waits on B.
    children[0] = doc(a, 0, { state: "done" });
    const after = buildPiGraph(rows, { children: () => children });
    expect(after.nodes.get(a.id)).toMatchObject({ unblocks: 0, status: { kind: "done" } });
    expect(after.nodes.get(b.id)?.waitingOn).toBeUndefined();
    expect(after.nodes.get(b.id)?.status).toEqual({ kind: "queued", position: 1 });
    expect(after.nodes.get(c.id)).toMatchObject({ waitingOn: [b.id] });

    // A dropped B shows as dropped, unblocks nothing, and holds C up no longer.
    children[1] = doc(b, 1, { dependsOn: [a.id], state: "dropped" });
    const dropped = buildPiGraph(rows, { children: () => children });
    expect(dropped.nodes.get(b.id)).toMatchObject({
      lifecycle: "dropped",
      status: { kind: "dropped" },
      unblocks: 0,
    });
    expect(dropped.nodes.get(c.id)?.waitingOn).toBeUndefined();
  });

  it("names a pi tree's project by its root id, and nothing for other ids", async () => {
    const { rows, root, build } = await rowsWithTree();
    expect(piProjectOf(rows, root.id)).toBe("p1");
    expect(piProjectOf(rows, "17")).toBeUndefined();
    // Any node finds its tree; the graph only asks with root ids.
    expect(piProjectOf(rows, build.id)).toBe("p1");
  });
});
