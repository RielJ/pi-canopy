import { describe, expect, it } from "vitest";
import { graphEdge, graphNode } from "@/mocks/graph-mock";
import { treeEdges } from "../tree";

const parentOf = (edges: ReturnType<typeof treeEdges>): Record<string, string> =>
  Object.fromEntries(edges.map((edge) => [edge.target, edge.source]));

describe("treeEdges", () => {
  // The "Auto-run dependent sibling tasks" feature: six branches of one HEAD, four of them
  // waiting on one sibling. A node that waits on one sibling hangs under it.
  it("puts a node that waits on one sibling under that sibling", () => {
    const children = ["turn", "gates", "marker", "judge", "toggle", "web"];
    const nodes = [graphNode("head"), ...children.map((id) => graphNode(id, { parentId: "head" }))];
    const edges = [
      ...children.map((id) => graphEdge("parent", "head", id)),
      graphEdge("dependency", "turn", "gates"),
      graphEdge("dependency", "gates", "marker"),
      graphEdge("dependency", "gates", "judge"),
      graphEdge("dependency", "marker", "web"),
    ];
    expect(parentOf(treeEdges({ nodes, edges }))).toEqual({
      turn: "head",
      gates: "turn",
      marker: "gates",
      judge: "gates",
      toggle: "head",
      web: "marker",
    });
  });

  // b waits on a, so it is the deeper of the two c waits on: every line into c points down.
  it("puts a node that waits on several siblings under the deepest", () => {
    const nodes = ["head", "a", "b", "other", "c"].map((id) =>
      graphNode(id, { parentId: id === "head" ? null : "head" }),
    );
    const edges = [
      ...["a", "b", "other", "c"].map((id) => graphEdge("parent", "head", id)),
      graphEdge("dependency", "a", "b"),
      ...["b", "other", "a"].map((id) => graphEdge("dependency", id, "c")),
    ];
    const tree = treeEdges({ nodes, edges });
    expect(parentOf(tree)).toEqual({ a: "head", b: "a", other: "head", c: "b" });
  });

  it("breaks a tie in one row by number, not by the order the nodes arrive in", () => {
    const nodes = [
      graphNode("head", { number: 1 }),
      graphNode("b", { parentId: "head", number: 3 }),
      graphNode("a", { parentId: "head", number: 2 }),
      graphNode("c", { parentId: "head", number: 4 }),
    ];
    const edges = [
      ...["a", "b", "c"].map((id) => graphEdge("parent", "head", id)),
      ...["a", "b"].map((id) => graphEdge("dependency", id, "c")),
    ];
    expect(parentOf(treeEdges({ nodes, edges })).c).toBe("b");
  });

  it("puts a node that waits on or builds on several siblings of one row under the last", () => {
    const nodes = ["head", "a", "b", "c"].map((id) =>
      graphNode(id, { parentId: id === "head" ? null : "head" }),
    );
    const edges = [
      ...["a", "b", "c"].map((id) => graphEdge("parent", "head", id)),
      graphEdge("builds_on", "b", "c"),
      graphEdge("dependency", "a", "c"),
    ];
    expect(parentOf(treeEdges({ nodes, edges })).c).toBe("b");
  });

  it("keeps the fork parent when the one node it waits on is not its sibling", () => {
    // x waits on b, a child of a: b is x's cousin, so x stays under its own parent.
    const nodes = [
      graphNode("head"),
      graphNode("a", { parentId: "head" }),
      graphNode("b", { parentId: "a" }),
      graphNode("x", { parentId: "head" }),
    ];
    const edges = [
      graphEdge("parent", "head", "a"),
      graphEdge("parent", "a", "b"),
      graphEdge("parent", "head", "x"),
      graphEdge("dependency", "b", "x"),
    ];
    const tree = treeEdges({ nodes, edges });
    expect(parentOf(tree).x).toBe("head");
  });

  it("counts only shown dependencies: a node whose other dependency is hidden hangs under the one shown", () => {
    const nodes = ["head", "a", "b"].map((id) =>
      graphNode(id, { parentId: id === "head" ? null : "head" }),
    );
    const edges = [
      graphEdge("parent", "head", "a"),
      graphEdge("parent", "head", "b"),
      graphEdge("dependency", "a", "b"),
      graphEdge("dependency", "gone", "b"),
    ];
    expect(parentOf(treeEdges({ nodes, edges })).b).toBe("a");
  });

  it("keeps the fork parent when the waited-on node is hidden or in another root", () => {
    const nodes = [
      graphNode("head"),
      graphNode("a", { parentId: "head" }),
      graphNode("b", { parentId: "head" }),
      graphNode("x", { rootId: "r2" }),
    ];
    const edges = [
      graphEdge("parent", "head", "a"),
      graphEdge("parent", "head", "b"),
      graphEdge("dependency", "gone", "a"),
      graphEdge("dependency", "x", "b"),
    ];
    expect(parentOf(treeEdges({ nodes, edges }))).toEqual({ a: "head", b: "head" });
  });

  it("survives a dependency cycle in bad data and gives every node one parent at most", () => {
    const nodes = ["head", "a", "b"].map((id) =>
      graphNode(id, { parentId: id === "head" ? null : "head" }),
    );
    const edges = [
      graphEdge("parent", "head", "a"),
      graphEdge("parent", "head", "b"),
      graphEdge("dependency", "a", "b"),
      graphEdge("dependency", "b", "a"),
    ];
    const tree = treeEdges({ nodes, edges });
    expect(new Set(tree.map((edge) => edge.target)).size).toBe(tree.length);
    // Walking up from any node reaches the HEAD.
    const up = parentOf(tree);
    for (const start of ["a", "b"]) {
      let id: string | undefined = start;
      for (let hops = 0; id !== undefined && id !== "head" && hops < 5; hops += 1) id = up[id];
      expect(id).toBe("head");
    }
  });
});
