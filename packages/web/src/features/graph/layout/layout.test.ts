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

  it("puts a sibling one row below the sibling it waits on; free siblings stay in the first row", async () => {
    const nodes = [
      graphNode("head"),
      graphNode("a", { parentId: "head" }),
      graphNode("b", { parentId: "head" }),
      graphNode("c", { parentId: "head" }),
    ];
    const edges = [
      graphEdge("parent", "head", "a"),
      graphEdge("parent", "head", "b"),
      graphEdge("parent", "head", "c"),
      graphEdge("dependency", "a", "b"),
    ];
    const { positions } = await layoutGraph({ elk, nodes, edges });
    const y = (id: string) => positions.get(id)?.y ?? Number.NaN;
    expect(y("c")).toBe(y("a"));
    expect(y("b")).toBeGreaterThan(y("a"));
  });

  it("ignores an edge whose ends are in different roots or missing", async () => {
    const nodes = [graphNode("a"), graphNode("b", { rootId: "r2" })];
    const edges = [graphEdge("dependency", "a", "b"), graphEdge("parent", "a", "gone")];
    const { positions } = await layoutGraph({ elk, nodes, edges });
    expect(positions.size).toBe(2);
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
