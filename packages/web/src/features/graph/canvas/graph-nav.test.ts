import { describe, expect, it } from "vitest";
import { graphEdge } from "@/mocks/graph-mock";
import { focusViewport, lineageOf, nextInDirection } from "./graph-nav";
import { CARD_HEIGHT, CARD_WIDTH } from "../layout/layout";

describe("lineageOf", () => {
  // a → b → d, a → c, and c depends on b (b ⇢ c).
  const edges = [
    graphEdge("parent", "a", "b"),
    graphEdge("parent", "b", "d"),
    graphEdge("parent", "a", "c"),
    graphEdge("dependency", "b", "c"),
  ];

  it("takes ancestors and descendants through parent and dependency edges", () => {
    expect([...lineageOf("b", edges)].toSorted()).toEqual(["a", "b", "c", "d"]);
  });

  it("leaves out siblings", () => {
    expect([...lineageOf("d", edges)].toSorted()).toEqual(["a", "b", "d"]);
  });
});

describe("nextInDirection", () => {
  //    a
  //  b   c
  //  d
  const positions = new Map([
    ["a", { x: 150, y: 0 }],
    ["b", { x: 0, y: 200 }],
    ["c", { x: 300, y: 200 }],
    ["d", { x: 0, y: 400 }],
  ]);

  it("moves to the nearest card in the cone of the arrow", () => {
    expect(nextInDirection({ from: "b", direction: "right", positions })).toBe("c");
    expect(nextInDirection({ from: "c", direction: "left", positions })).toBe("b");
    expect(nextInDirection({ from: "b", direction: "down", positions })).toBe("d");
    expect(nextInDirection({ from: "b", direction: "up", positions })).toBe("a");
  });

  it("prefers a card in the same row over a nearer one a row down", () => {
    // Positions from the mock docs graph at a 280 px column and 160 px row pitch.
    const row = new Map([
      ["from", { x: 0, y: 0 }],
      ["diagonal", { x: 250, y: 160 }],
      ["same-row", { x: 600, y: 0 }],
    ]);
    expect(nextInDirection({ from: "from", direction: "right", positions: row })).toBe("same-row");
  });

  it("stays put when nothing lies that way", () => {
    expect(nextInDirection({ from: "a", direction: "up", positions })).toBeUndefined();
    expect(nextInDirection({ from: "missing", direction: "up", positions })).toBeUndefined();
  });
});

describe("focusViewport", () => {
  const positions = new Map([
    ["head", { x: 0, y: 0 }],
    ["a", { x: -400, y: 200 }],
    ["b", { x: 400, y: 200 }],
    ["far", { x: 40_000, y: 40_000 }],
  ]);
  const size = { width: 1000, height: 800 };

  it("centres the focused card at the zoom that fits its lineage", () => {
    const view = focusViewport({ focus: "b", lineage: new Set(["head", "b"]), positions, ...size });
    expect(view).toEqual({ x: 400 + CARD_WIDTH / 2, y: 200 + CARD_HEIGHT / 2, zoom: 1 });
  });

  it("zooms out until the lineage fits, never past the floor", () => {
    const wide = focusViewport({
      focus: "a",
      lineage: new Set(["a", "b", "head"]),
      positions,
      ...size,
    });
    expect(wide?.zoom).toBeLessThan(1);
    expect(wide?.zoom).toBeGreaterThan(0.5);
    const huge = focusViewport({ focus: "a", lineage: new Set(["a", "far"]), positions, ...size });
    expect(huge?.zoom).toBe(0.1);
    expect(huge).toMatchObject({ x: -400 + CARD_WIDTH / 2, y: 200 + CARD_HEIGHT / 2 });
  });

  it("gives nothing before the canvas has a size or for a card with no position", () => {
    const lineage = new Set(["head"]);
    expect(focusViewport({ focus: "head", lineage, positions, width: 0, height: 0 })).toBeNull();
    expect(focusViewport({ focus: "gone", lineage, positions, ...size })).toBeNull();
  });
});
