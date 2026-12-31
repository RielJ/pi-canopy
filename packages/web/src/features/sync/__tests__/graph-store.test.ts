import { describe, expect, it } from "vitest";
import { createGraphSync } from "../graph-store";
import { graphEdge, graphNode, graphPatch } from "@/mocks/graph-mock";

describe("graph store", () => {
  it("replaces everything on a reset patch", () => {
    const graph = createGraphSync("r1");
    graph.applyPatch(
      graphPatch({
        reset: true,
        upsertNodes: [graphNode("a"), graphNode("b", { parentId: "a" })],
        upsertEdges: [graphEdge("parent", "a", "b")],
      }),
    );
    expect(graph.store.getState().loaded).toBe(true);

    graph.applyPatch(graphPatch({ reset: true, upsertNodes: [graphNode("c")] }));
    const state = graph.store.getState();
    expect([...state.nodes.keys()]).toEqual(["c"]);
    expect(state.edges.size).toBe(0);
  });

  it("takes a hand-over that changes only what an edge says", () => {
    const graph = createGraphSync("r1");
    const edge = graphEdge("dependency", "a", "b");
    graph.applyPatch(graphPatch({ reset: true, upsertEdges: [{ ...edge, handOver: "open" }] }));
    graph.applyPatch(graphPatch({ upsertEdges: [{ ...edge, handOver: "over" }] }));
    expect(graph.store.getState().edges.get(edge.id)?.handOver).toBe("over");
  });

  it("upserts and removes incrementally, bumping topology only on shape changes", () => {
    const graph = createGraphSync("r1");
    graph.applyPatch(
      graphPatch({
        reset: true,
        upsertNodes: [graphNode("a"), graphNode("b", { parentId: "a" })],
        upsertEdges: [graphEdge("parent", "a", "b")],
      }),
    );
    const first = graph.store.getState();
    const nodeA = first.nodes.get("a");

    // A status change: same ids, so layout keeps its topology; untouched nodes keep identity.
    graph.applyPatch(
      graphPatch({ upsertNodes: [graphNode("b", { status: { kind: "building" } })] }),
    );
    const second = graph.store.getState();
    expect(second.nodes.get("b")?.status).toEqual({ kind: "building" });
    expect(second.nodes.get("a")).toBe(nodeA);
    expect(second.topology).toBe(first.topology);

    // A move is one: it changes a line.
    graph.applyPatch(graphPatch({ upsertNodes: [graphNode("b", { afterId: "a" })] }));
    expect(graph.store.getState().topology).toBe(second.topology + 1);

    graph.applyPatch(
      graphPatch({
        upsertNodes: [graphNode("c", { parentId: "a" })],
        upsertEdges: [graphEdge("parent", "a", "c")],
        removeNodeIds: ["b"],
        removeEdgeIds: ["parent:a:b"],
      }),
    );
    const third = graph.store.getState();
    expect([...third.nodes.keys()]).toEqual(["a", "c"]);
    expect([...third.edges.keys()]).toEqual(["parent:a:c"]);
    expect(third.topology).toBe(second.topology + 2);
  });

  it("keeps node identity across a reset that repeats the same values", () => {
    const graph = createGraphSync(undefined);
    graph.applyPatch(graphPatch({ reset: true, upsertNodes: [graphNode("a")] }));
    const before = graph.store.getState();
    graph.applyPatch(graphPatch({ reset: true, upsertNodes: [graphNode("a")] }));
    const after = graph.store.getState();
    expect(after.nodes.get("a")).toBe(before.nodes.get("a"));
    expect(after.topology).toBe(before.topology);
  });

  it("tells nobody about a patch that changes nothing, such as the reset after a reconnect", () => {
    const graph = createGraphSync(undefined);
    const first = graphPatch({
      reset: true,
      upsertNodes: [graphNode("a"), graphNode("b", { parentId: "a" })],
      upsertEdges: [graphEdge("parent", "a", "b")],
    });
    graph.applyPatch(first);
    const before = graph.store.getState();
    let notified = 0;
    graph.store.subscribe(() => (notified += 1));

    graph.applyPatch(first);

    expect(notified).toBe(0);
    expect(graph.store.getState().nodes).toBe(before.nodes);
    expect(graph.store.getState().edges).toBe(before.edges);
  });

  it("keeps the edges map when a patch changes only a node", () => {
    const graph = createGraphSync(undefined);
    graph.applyPatch(
      graphPatch({
        reset: true,
        upsertNodes: [graphNode("a"), graphNode("b", { parentId: "a" })],
        upsertEdges: [graphEdge("parent", "a", "b")],
      }),
    );
    const before = graph.store.getState();

    graph.applyPatch(
      graphPatch({ upsertNodes: [graphNode("b", { parentId: "a", title: "New" })] }),
    );

    const after = graph.store.getState();
    expect(after.nodes).not.toBe(before.nodes);
    expect(after.nodes.get("a")).toBe(before.nodes.get("a"));
    expect(after.edges).toBe(before.edges);
  });

  it("clears an error with a patch that changes nothing else", () => {
    const graph = createGraphSync(undefined);
    const first = graphPatch({ reset: true, upsertNodes: [graphNode("a")] });
    graph.applyPatch(first);
    graph.fail("Lost the connection");

    graph.applyPatch(first);

    expect(graph.store.getState().error).toBeUndefined();
  });
});
