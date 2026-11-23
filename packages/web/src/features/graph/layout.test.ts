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

  it("keeps a dependent sibling in its parent's row: dependency edges don't move cards", async () => {
    const nodes = [
      graphNode("head"),
      graphNode("a", { parentId: "head" }),
      graphNode("b", { parentId: "head" }),
    ];
    const edges = [
      graphEdge("parent", "head", "a"),
      graphEdge("parent", "head", "b"),
      graphEdge("dependency", "a", "b"),
    ];
    const { positions } = await layoutGraph({ elk, nodes, edges });
    expect(positions.get("b")?.y).toBe(positions.get("a")?.y);
  });

  it("ignores an edge whose ends are in different roots or missing", async () => {
    const nodes = [graphNode("a"), graphNode("b", { rootId: "r2" })];
    const edges = [graphEdge("dependency", "a", "b"), graphEdge("parent", "a", "gone")];
    const { positions } = await layoutGraph({ elk, nodes, edges });
    expect(positions.size).toBe(2);
  });

  // Spec §6.7 budget: layout < 300 ms for 500 nodes. Measured here on this thread for a signal in
  // CI; the in-browser worker time is in the M3 report. The bound is loose so CI noise can't flake.
  it("lays out 500 nodes within budget", async ({ annotate }) => {
    const graph = growRootGraph({ rootId: "big", count: 500, seed: 7, now: 0 });
    // Warm the JIT first: the app warms its worker the same way (`layout-engine.ts`).
    for (let i = 0; i < 2; i += 1) await layoutGraph({ elk, ...graph });
    const runs: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const { positions, ms } = await layoutGraph({ elk, ...graph });
      expect(positions.size).toBe(500);
      runs.push(ms);
    }
    const best = Math.min(...runs);
    await annotate(`layout 500 nodes: ${runs.map((ms) => ms.toFixed(0)).join(", ")} ms`);
    expect(best).toBeLessThan(600);
  });
});
