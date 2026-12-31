import { graphEdge, graphNode } from "@/mocks/graph-mock";
import type { TreeEdge, TreeNode } from "@pi-canopy/shared/tree/tree";
import { describe, expect, it } from "vitest";
import {
  childrenByParent,
  childrenOf,
  dependsOnOf,
  forkGroupOf,
  handsOverTo,
  linkCandidates,
  pullPrompts,
  siblingsOf,
  waitsOnOf,
} from "../lineage";

function byId<T extends { id: string }>(items: T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]));
}

const nodes = byId<TreeNode>([
  graphNode("head"),
  graphNode("a", { parentId: "head", forkGroupId: "g1", kind: "fork", status: { kind: "done" } }),
  graphNode("b", { parentId: "head", forkGroupId: "g1", kind: "fork" }),
  graphNode("c", { parentId: "head", forkGroupId: "g1", kind: "fork", status: { kind: "done" } }),
  graphNode("other", { parentId: "head", forkGroupId: "g2", kind: "fork" }),
  graphNode("deep", { parentId: "b", forkGroupId: "g3", kind: "fork" }),
]);

describe("childrenByParent", () => {
  it("indexes every thread's children in graph order and leaves roots out", () => {
    const byParent = childrenByParent(nodes);
    expect(byParent.get("head")?.map((node) => node.id)).toEqual(["a", "b", "c", "other"]);
    expect(byParent.get("b")?.map((node) => node.id)).toEqual(["deep"]);
    expect(byParent.get("deep")).toBeUndefined();
  });
});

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

describe("forkGroupOf", () => {
  it("lists the whole fork group, the thread included, counting the Done ones", () => {
    const group = forkGroupOf(nodes, "b");
    expect(group.nodes.map((node) => node.id)).toEqual(["a", "b", "c"]);
    expect(group.done).toBe(2);
  });

  it("gives a HEAD and an unknown thread an empty group", () => {
    expect(forkGroupOf(nodes, "head")).toEqual({ nodes: [], done: 0 });
    expect(forkGroupOf(nodes, "missing")).toEqual({ nodes: [], done: 0 });
  });
});

describe("childrenOf", () => {
  it("lists the threads whose parent is this one in graph order, counting the Done ones", () => {
    const children = childrenOf(nodes, "head");
    expect(children.nodes.map((node) => node.id)).toEqual(["a", "b", "c", "other"]);
    expect(children.done).toBe(2);
  });

  it("finds children across fork groups, and none for a leaf or an unknown thread", () => {
    expect(childrenOf(nodes, "b").nodes.map((node) => node.id)).toEqual(["deep"]);
    expect(childrenOf(nodes, "deep")).toEqual({ nodes: [], done: 0 });
    expect(childrenOf(nodes, "missing")).toEqual({ nodes: [], done: 0 });
  });
});

describe("waitsOnOf", () => {
  const edges = byId<TreeEdge>([
    graphEdge("parent", "head", "b"),
    graphEdge("dependency", "a", "b"),
    graphEdge("dependency", "other", "b"),
    graphEdge("dependency", "b", "deep"),
    graphEdge("dependency", "gone", "b"),
  ]);

  it("follows dependency edges into the thread, skipping parents and unknown threads", () => {
    expect(waitsOnOf(nodes, edges, "b").map(({ node }) => node.id)).toEqual(["a", "other"]);
  });

  it("is empty for a thread that waits on nothing", () => {
    expect(waitsOnOf(nodes, edges, "a")).toEqual([]);
  });
});

it("says on both ends of a hand-over what it is and how it stands", () => {
  const wait = { ...graphEdge("dependency", "a", "b"), need: "the red" };
  const notes = (handOver: "open" | "over" | "lost") => {
    const edges = byId<TreeEdge>([{ ...wait, handOver }, graphEdge("dependency", "a", "c")]);
    const ends = [waitsOnOf(nodes, edges, "b"), handsOverTo(nodes, edges, "a")];
    return ends.map((links) => links.map(({ node, note }) => `${node.id}: ${note}`));
  };
  expect(notes("open")).toEqual([
    ["a: the red, not handed over yet"],
    ["b: the red, not handed over yet"],
  ]);
  expect(notes("over")).toEqual([["a: the red, handed over"], ["b: the red, handed over"]]);
  expect(notes("lost")).toEqual([["a: the red, does not come"], ["b: the red, does not come"]]);
});

describe("dependsOnOf", () => {
  it("lists every dependency id, including threads the topic doesn't list", () => {
    const edges = byId<TreeEdge>([
      graphEdge("dependency", "a", "b"),
      graphEdge("dependency", "gone", "b"),
      graphEdge("parent", "head", "b"),
      graphEdge("dependency", "b", "c"),
    ]);
    expect(dependsOnOf(edges, "b")).toEqual(["a", "gone"]);
    expect(dependsOnOf(edges, "head")).toEqual([]);
  });
});

describe("linkCandidates", () => {
  it("offers every thread in the root except itself, its descendants and current links", () => {
    const withGrandchild = byId<TreeNode>([
      ...nodes.values(),
      graphNode("deeper", { parentId: "deep", kind: "fork" }),
    ]);
    const ids = linkCandidates(withGrandchild, "b", ["a"]).map((node) => node.id);
    expect(ids).toEqual(["head", "c", "other"]);
  });

  it("leaves out threads of other roots", () => {
    const mixed = byId<TreeNode>([...nodes.values(), graphNode("x", { rootId: "r2" })]);
    expect(linkCandidates(mixed, "a", []).map((node) => node.id)).not.toContain("x");
  });
});

describe("pullPrompts", () => {
  const edges = byId<TreeEdge>([
    graphEdge("dependency", "other", "b"),
    graphEdge("dependency", "a", "b"),
  ]);
  const done = byId<TreeNode>([
    ...nodes.values(),
    graphNode("other", {
      parentId: "head",
      forkGroupId: "g2",
      kind: "fork",
      status: { kind: "done" },
    }),
  ]);

  it("lists Done siblings, then Done dependencies, once each", () => {
    const ids = pullPrompts({ nodes: done, edges, threadId: "b", pulledFrom: [], dismissed: [] });
    expect(ids.map((node) => node.id)).toEqual(["a", "c", "other"]);
  });

  it("skips threads already pulled or dismissed, and ones not Done", () => {
    const ids = pullPrompts({
      nodes: done,
      edges,
      threadId: "b",
      pulledFrom: ["a"],
      dismissed: ["other"],
    });
    expect(ids.map((node) => node.id)).toEqual(["c"]);
    expect(
      pullPrompts({ nodes, edges, threadId: "b", pulledFrom: [], dismissed: [] }).map((n) => n.id),
    ).toEqual(["a", "c"]);
  });
});
