import { SAMPLE_DRAWN, SAMPLE_TREE } from "@pi-canopy/shared/places/sample-tree";
import ELK from "elkjs/lib/elk.bundled.js";
import { describe, expect, it } from "vitest";
import { graphEdge, graphNode, growRootGraph } from "@/mocks/graph-mock";
import { CARD_HEIGHT, CARD_WIDTH, ROOT_GAP, ROW_GAP, layoutGraph } from "../layout";

// The bundled build runs ELK on this thread; the app runs the same code in a Web Worker.
const elk = new ELK();

/** Pairs of cards that cover each other. */
function overlapping(positions: ReadonlyMap<string, { x: number; y: number }>): string[] {
  const cards = [...positions];
  return cards.flatMap(([id, a], i) =>
    cards
      .slice(i + 1)
      .filter(
        ([, b]) => Math.abs(a.x - b.x) < CARD_WIDTH - 0.01 && Math.abs(a.y - b.y) < CARD_HEIGHT,
      )
      .map(([other]) => `${id}/${other}`),
  );
}

describe("layoutGraph", () => {
  // ELK packs separate trees into free space by default. Layout sets each row itself, so packed
  // trees would land on top of one another.
  it("keeps cards apart when a root holds several trees", async () => {
    const nodes = [
      graphNode("head"),
      ...["a", "b", "c"].map((id) => graphNode(id, { parentId: "head" })),
      graphNode("loose"),
      ...["d", "e"].map((id) => graphNode(id, { parentId: "loose" })),
      graphNode("alone"),
      graphNode("alone-too"),
    ];
    const edges = nodes.flatMap((node) =>
      node.parentId === null ? [] : [graphEdge("parent", node.parentId, node.id)],
    );
    const { positions } = await layoutGraph({ elk, nodes, edges });
    expect(positions.size).toBe(nodes.length);
    expect(overlapping(positions)).toEqual([]);
  });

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

  it("puts the sessions a session started in the row below it", async () => {
    const nodes = [
      graphNode("started-1", { rootId: "started-1" }),
      graphNode("starter", { rootId: "starter" }),
      graphNode("started-2", { rootId: "started-2" }),
      graphNode("agent", { rootId: "started-2", parentId: "started-2" }),
    ];
    const started = new Map([
      ["started-1", "starter"],
      ["started-2", "starter"],
    ]);
    const { positions, tree } = await layoutGraph({ elk, nodes, edges: [], started });
    const row = (id: string) => (positions.get(id)?.y ?? Number.NaN) / (CARD_HEIGHT + ROW_GAP);
    expect(["starter", "started-1", "started-2", "agent"].map(row)).toEqual([0, 1, 1, 2]);
    expect(tree).toHaveLength(3);
    expect(overlapping(positions)).toEqual([]);
  });

  it("keeps the row number of a started session when its starter is hidden", async () => {
    const nodes = [
      graphNode("head"),
      graphNode("first", { parentId: "head" }),
      graphNode("starter", { parentId: "head", afterId: "first" }),
      graphNode("started", { rootId: "started" }),
    ];
    const started = new Map([["started", "starter"]]);
    const lastRow = async (hidden: readonly string[]) => {
      const isShown = (id: string) => !hidden.includes(id);
      return (await layoutGraph({ elk, nodes, edges: [], isShown, started })).rows.at(-1)?.row;
    };
    const row = await lastRow([]);
    expect(row).toBeGreaterThan(1);
    expect(await lastRow(["starter"])).toBe(row);
    expect(await lastRow(["head", "first", "starter"])).toBe(row);
  });

  it("keeps a started session on its own when its starter is not shown", async () => {
    const { positions, tree } = await layoutGraph({
      elk,
      nodes: [graphNode("started", { rootId: "started" })],
      edges: [],
      started: new Map([["started", "gone"]]),
    });
    expect(positions.get("started")).toEqual({ x: 0, y: 0 });
    expect(tree).toEqual([]);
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

  // The other half of this check is in `core/src/features/trees/children/__tests__/list-nodes.test.ts`.
  it("draws the sample tree as `list_nodes` shows it: a wait lowers a card, not its line", async () => {
    const nodes = SAMPLE_TREE.map(({ id, parentId, afterId }) =>
      graphNode(id, { parentId, ...(afterId === null ? {} : { afterId }) }),
    );
    const edges = SAMPLE_TREE.flatMap(({ id, dependsOn }) =>
      dependsOn.map((source) => graphEdge("dependency", source, id)),
    );
    const { positions, tree, rows } = await layoutGraph({ elk, nodes, edges });
    const rowOf = (id: string) => rows.find(({ y }) => y === positions.get(id)?.y)?.row;
    expect(
      tree.map(({ source, target }) => ({ id: target, above: source, row: rowOf(target) })),
    ).toEqual(SAMPLE_DRAWN);
    expect(overlapping(positions)).toEqual([]);
  });

  it("leaves out a row whose cards are all hidden, and keeps the numbers of the others", async () => {
    const nodes = [
      graphNode("head"),
      graphNode("a", { parentId: "head" }),
      graphNode("b", { parentId: "head", afterId: "a" }),
    ];
    const { rows, tree } = await layoutGraph({
      elk,
      nodes,
      edges: [],
      isShown: (id) => id !== "a",
    });
    expect(rows).toEqual([
      { row: 0, y: 0 },
      { row: 2, y: CARD_HEIGHT + ROW_GAP },
    ]);
    expect(tree).toMatchObject([{ source: "head", target: "b" }]);
  });

  // thread-structure FR-G3: a tree, each parent centred over its children, children in the
  // order they were created.
  it("centres each parent over its children and keeps their order", async () => {
    const nodes = [
      graphNode("head"),
      graphNode("a", { parentId: "head" }),
      graphNode("b", { parentId: "head" }),
      graphNode("c", { parentId: "head" }),
      graphNode("a1", { parentId: "a" }),
      graphNode("a2", { parentId: "a" }),
      graphNode("c1", { parentId: "c" }),
    ];
    const edges = nodes.flatMap((node) =>
      node.parentId === null ? [] : [graphEdge("parent", node.parentId, node.id)],
    );
    const { positions } = await layoutGraph({ elk, nodes, edges });
    const at = (id: string) => positions.get(id) ?? { x: Number.NaN, y: Number.NaN };
    const centre = (id: string) => at(id).x + CARD_WIDTH / 2;
    const row = (depth: number) => depth * (CARD_HEIGHT + ROW_GAP);

    expect(centre("head")).toBeCloseTo((centre("a") + centre("c")) / 2);
    expect(centre("a")).toBeCloseTo((centre("a1") + centre("a2")) / 2);
    expect(centre("c")).toBeCloseTo(centre("c1"));
    expect(centre("a")).toBeLessThan(centre("b"));
    expect(centre("b")).toBeLessThan(centre("c"));
    expect(at("head").y).toBe(row(0));
    for (const id of ["a", "b", "c"]) expect(at(id).y).toBe(row(1));
    for (const id of ["a1", "a2", "c1"]) expect(at(id).y).toBe(row(2));
    const xs = nodes.map((node) => at(node.id).x).toSorted((p, q) => p - q);
    expect(xs[0]).toBe(0);
  });

  it("keeps cards on one row apart in a deep, wide tree", async () => {
    const graph = growRootGraph({ rootId: "r1", count: 60, seed: 5, now: 0 });
    const { positions } = await layoutGraph({ elk, ...graph });
    const cards = [...positions.values()];
    for (const [i, a] of cards.entries()) {
      for (const b of cards.slice(i + 1)) {
        if (a.y !== b.y) continue;
        expect(Math.abs(a.x - b.x)).toBeGreaterThanOrEqual(CARD_WIDTH);
      }
    }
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
