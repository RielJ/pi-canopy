import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import { describe, expect, it } from "vitest";
import { graphEdge, graphNode } from "@/mocks/graph-mock";
import { threadListRows } from "../thread-list-rows";

//  head (waiting)
//  ├ a "Alpha" (building)
//  │ └ c "Gamma" (done)
//  └ b "Beta" (waiting_on_sibling), depends on a
//  other (a second root)
const nodes = new Map<string, TreeNode>(
  [
    graphNode("head", { title: "Root", status: { kind: "waiting", settled: 0, total: 2 } }),
    graphNode("a", { parentId: "head", title: "Alpha", status: { kind: "building" } }),
    graphNode("b", { parentId: "head", title: "Beta", status: { kind: "waiting_on_sibling" } }),
    graphNode("c", { parentId: "a", title: "Gamma", status: { kind: "done" } }),
    graphNode("other", { rootId: "r2", title: "Other root" }),
  ].map((n) => [n.id, n]),
);
const edges = [
  graphEdge("parent", "head", "a"),
  graphEdge("parent", "head", "b"),
  graphEdge("parent", "a", "c"),
  graphEdge("dependency", "a", "b"),
];

const summary = (rows: ReturnType<typeof threadListRows>) =>
  rows.map((row) => `${"  ".repeat(row.depth)}${row.node.id}${row.matched ? "" : " (context)"}`);

describe("threadListRows", () => {
  it("lists every thread depth first, children under their parent", () => {
    expect(summary(threadListRows(nodes, edges, {}))).toEqual([
      "head",
      "  a",
      "    c",
      "  b",
      "other",
    ]);
  });

  it("names the threads each one waits on", () => {
    const rows = threadListRows(nodes, edges, {});
    expect(rows.find((row) => row.node.id === "b")?.waitsOn).toEqual(["Alpha"]);
    expect(rows.find((row) => row.node.id === "a")?.waitsOn).toEqual([]);
  });

  it("keeps the ancestors of a match as context rows, and drops the rest", () => {
    expect(summary(threadListRows(nodes, edges, { q: "gamma" }))).toEqual([
      "head (context)",
      "  a (context)",
      "    c",
    ]);
  });

  it("drops settled threads under Hide settled", () => {
    expect(summary(threadListRows(nodes, edges, { hideSettled: true }))).toEqual([
      "head",
      "  a",
      "  b",
      "other",
    ]);
  });

  it("returns no rows when nothing matches", () => {
    expect(threadListRows(nodes, edges, { q: "nothing" })).toEqual([]);
  });

  it("starts a tree at a thread whose parent is missing, and survives a deep chain", () => {
    const chain = new Map<string, TreeNode>();
    for (let i = 0; i < 2000; i++) {
      const id = `n${i}`;
      chain.set(id, graphNode(id, { parentId: i === 0 ? "gone" : `n${i - 1}` }));
    }
    const rows = threadListRows(chain, [], {});
    expect(rows).toHaveLength(2000);
    expect(rows[0]?.depth).toBe(0);
    expect(rows[1999]?.depth).toBe(1999);
  });
});

it("puts a session below the one that started it", () => {
  const all = new Map(
    ["started", "starter"].map((id) => [id, graphNode(id, { rootId: id })] as const),
  );
  const rows = threadListRows(all, [], {}, new Map([["started", "starter"]]));
  expect(rows.map(({ node, depth }) => [node.id, depth])).toEqual([
    ["starter", 0],
    ["started", 1],
  ]);
});
