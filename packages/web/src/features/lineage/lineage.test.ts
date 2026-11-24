import { graphEdge, graphNode } from "@/mocks/graph-mock";
import type { GraphEdge, GraphNode } from "@pi-canopy/shared";
import { describe, expect, it } from "vitest";
import { siblingsOf, waitsOnOf } from "./lineage";

function byId<T extends { id: string }>(items: T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]));
}

const nodes = byId<GraphNode>([
  graphNode("head"),
  graphNode("a", { parentId: "head", forkGroupId: "g1", kind: "fork", status: { kind: "done" } }),
  graphNode("b", { parentId: "head", forkGroupId: "g1", kind: "fork" }),
  graphNode("c", { parentId: "head", forkGroupId: "g1", kind: "fork", status: { kind: "done" } }),
  graphNode("other", { parentId: "head", forkGroupId: "g2", kind: "fork" }),
  graphNode("deep", { parentId: "b", forkGroupId: "g3", kind: "fork" }),
]);

describe("siblingsOf", () => {
  it("lists the other branches of the fork group in graph order, counting the Done ones", () => {
    const siblings = siblingsOf(nodes, "b");
    expect(siblings.nodes.map((node) => node.id)).toEqual(["a", "c"]);
    expect(siblings.done).toBe(2);
  });

  it("gives a HEAD no siblings, even when other roots' heads are listed", () => {
    expect(siblingsOf(nodes, "head")).toEqual({ nodes: [], done: 0 });
  });

  it("gives a lone branch and an unknown thread no siblings", () => {
    expect(siblingsOf(nodes, "deep")).toEqual({ nodes: [], done: 0 });
    expect(siblingsOf(nodes, "missing")).toEqual({ nodes: [], done: 0 });
  });
});

describe("waitsOnOf", () => {
  const edges = byId<GraphEdge>([
    graphEdge("parent", "head", "b"),
    graphEdge("dependency", "a", "b"),
    graphEdge("dependency", "other", "b"),
    graphEdge("dependency", "b", "deep"),
    graphEdge("dependency", "gone", "b"),
  ]);

  it("follows dependency edges into the thread, skipping parents and unknown threads", () => {
    expect(waitsOnOf(nodes, edges, "b").map((node) => node.id)).toEqual(["a", "other"]);
  });

  it("is empty for a thread that waits on nothing", () => {
    expect(waitsOnOf(nodes, edges, "a")).toEqual([]);
  });
});
