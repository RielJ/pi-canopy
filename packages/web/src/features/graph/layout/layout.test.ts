import ELK from "elkjs/lib/elk.bundled.js";
import { describe, expect, it } from "vitest";
import { graphEdge, graphNode, growRootGraph } from "@/mocks/graph-mock";
import { CARD_HEIGHT, CARD_WIDTH, ROOT_GAP, layoutGraph } from "./layout";

// The bundled build runs ELK on this thread; the app runs the same code in a Web Worker.
const elk = new ELK();

describe("layoutGraph", () => {
  it("places children below their parent and keeps cards apart", async () => {
    const nodes = [
      graphNode("a"),
      graphNode("b", { parentId: "a" }),
      graphNode("c", { parentId: "a" }),
    ];
    const edges = [graphEdge("parent", "a", "b"), graphEdge("parent", "a", "c")];
    const { positions } = await layoutGraph({ elk, nodes, edges });
    const [a, b, c] = ["a", "b", "c"].map((id) => positions.get(id));
    expect(a && b && c).toBeTruthy();
    if (!a || !b || !c) return;
    expect(b.y).toBeGreaterThanOrEqual(a.y + CARD_HEIGHT);
    expect(c.y).toBeGreaterThanOrEqual(a.y + CARD_HEIGHT);
    expect(Math.abs(b.x - c.x)).toBeGreaterThanOrEqual(CARD_WIDTH);
  });

  it("lays each root out on its own, side by side in first-seen order", async () => {
    const first = growRootGraph({ rootId: "r1", count: 8, seed: 1, now: 0 });
    const second = growRootGraph({ rootId: "r2", count: 8, seed: 2, now: 0 });
    const { positions } = await layoutGraph({
      elk,
      nodes: [...first.nodes, ...second.nodes],
      edges: [...first.edges, ...second.edges],
    });
    const rightOfFirst = Math.max(...first.nodes.map((n) => positions.get(n.id)?.x ?? 0));
    const leftOfSecond = Math.min(...second.nodes.map((n) => positions.get(n.id)?.x ?? 0));
    expect(positions.size).toBe(16);
    expect(leftOfSecond - (rightOfFirst + CARD_WIDTH)).toBeGreaterThanOrEqual(ROOT_GAP);
  });

  // Spec §1's "Auto-run dependent sibling tasks": six nodes under the HEAD, four of them in a
  // chain of "waits on" links.
  it("lays out by parent only: each child one row below its parent, one route per parent edge", async () => {
    const children = ["n1", "n2", "n3", "n4", "n5", "n6"];
    const nodes = [graphNode("head"), ...children.map((id) => graphNode(id, { parentId: "head" }))];
    const parents = children.map((id) => graphEdge("parent", "head", id));
    const edges = [
      ...parents,
      graphEdge("dependency", "n1", "n2"),
      graphEdge("dependency", "n2", "n3"),
      graphEdge("dependency", "n3", "n4"),
    ];
    const { positions, routes } = await layoutGraph({ elk, nodes, edges });
    expect([...routes.keys()].toSorted()).toEqual(parents.map((edge) => edge.id).toSorted());
    const y = (id: string) => positions.get(id)?.y ?? Number.NaN;
    for (const id of children) expect(y(id)).toBeGreaterThan(y("head") + CARD_HEIGHT);
    expect(new Set(children.map(y)).size).toBe(1);
  });

  it("routes each parent edge from its source card's bottom to its target card's top", async () => {
    const first = growRootGraph({ rootId: "r1", count: 6, seed: 3, now: 0 });
    const second = growRootGraph({ rootId: "r2", count: 6, seed: 4, now: 0 });
    const edges = [...first.edges, ...second.edges].filter((edge) => edge.kind === "parent");
    const { positions, routes } = await layoutGraph({
      elk,
      nodes: [...first.nodes, ...second.nodes],
      edges,
    });
    expect(routes.size).toBe(edges.length);
    for (const edge of edges) {
      const route = routes.get(edge.id) ?? [];
      const source = positions.get(edge.source);
      const target = positions.get(edge.target);
      const start = route[0];
      const end = route.at(-1);
      expect(source && target && start && end).toBeTruthy();
      if (!source || !target || !start || !end) continue;
      expect(start.y).toBeCloseTo(source.y + CARD_HEIGHT);
      expect(start.x).toBeGreaterThanOrEqual(source.x);
      expect(start.x).toBeLessThanOrEqual(source.x + CARD_WIDTH);
      expect(end.y).toBeCloseTo(target.y);
      expect(end.x).toBeGreaterThanOrEqual(target.x);
      expect(end.x).toBeLessThanOrEqual(target.x + CARD_WIDTH);
    }
  });

  it("ignores an edge whose ends are in different roots or missing", async () => {
    const nodes = [graphNode("a"), graphNode("b", { rootId: "r2" })];
    const edges = [graphEdge("dependency", "a", "b"), graphEdge("parent", "a", "gone")];
    const { positions, routes } = await layoutGraph({ elk, nodes, edges });
    expect(positions.size).toBe(2);
    expect(routes.size).toBe(0);
  });

  // The §6.7 time budget for this graph runs in `layout.bench.test.ts` (`just bench`).
  it("lays out 500 nodes", async () => {
    const graph = growRootGraph({ rootId: "big", count: 500, seed: 7, now: 0 });
    const { positions } = await layoutGraph({ elk, ...graph });
    expect(positions.size).toBe(500);
  });

  it("marks and measures only the first layout of the page load", async () => {
    await layoutGraph({ elk, nodes: [graphNode("a")], edges: [] });
    expect(performance.getEntriesByName("graph-layout-first", "mark")).toHaveLength(1);
    expect(performance.getEntriesByName("graph-layout-first", "measure")).toHaveLength(1);
  });
});
