import { describe, expect, it } from "vitest";
import { graphEdge } from "@/mocks/graph-mock";
import {
  focusViewport,
  initialViewport,
  lineageOf,
  nextInDirection,
  READABLE_ZOOM,
  TOP_INSET,
} from "./graph-nav";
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

  it("zooms out until the lineage fits, never below a readable zoom", () => {
    const wide = focusViewport({
      focus: "a",
      lineage: new Set(["a", "b", "head"]),
      positions,
      ...size,
    });
    expect(wide?.zoom).toBeLessThan(1);
    expect(wide?.zoom).toBeGreaterThan(0.5);
    const huge = focusViewport({ focus: "a", lineage: new Set(["a", "far"]), positions, ...size });
    expect(huge?.zoom).toBe(READABLE_ZOOM);
    expect(huge).toMatchObject({ x: -400 + CARD_WIDTH / 2, y: 200 + CARD_HEIGHT / 2 });
  });

  it("gives nothing before the canvas has a size or for a card with no position", () => {
    const lineage = new Set(["head"]);
    expect(focusViewport({ focus: "head", lineage, positions, width: 0, height: 0 })).toBeNull();
    expect(focusViewport({ focus: "gone", lineage, positions, ...size })).toBeNull();
  });
});

describe("initialViewport", () => {
  const size = { width: 1400, height: 760 };
  /** A screen x for a flow x under a viewport. */
  const screenX = (view: { x: number; zoom: number }, x: number) => view.x + x * view.zoom;
  /** A screen y for a flow y under a viewport. */
  const screenY = (view: { y: number; zoom: number }, y: number) => view.y + y * view.zoom;

  it("fits a graph that reads whole", () => {
    const positions = new Map([
      ["head", { x: 0, y: 0 }],
      ["a", { x: -300, y: 200 }],
      ["b", { x: 300, y: 200 }],
    ]);
    const view = initialViewport({ positions, ...size });
    expect(view?.zoom).toBe(1);
    // Centred: the gaps left of `a` and right of `b` match.
    const leftGap = screenX(view!, -300);
    const rightGap = size.width - screenX(view!, 300 + CARD_WIDTH);
    expect(leftGap).toBeCloseTo(rightGap);
  });

  it("opens a wide root at a readable zoom on its head", () => {
    // One head over 15 children: fitting all of them needs about 0.3.
    const positions = new Map([["head", { x: 2100, y: 0 }]]);
    for (let i = 0; i < 15; i += 1) positions.set(`c${i}`, { x: i * 300, y: 200 });
    const view = initialViewport({ positions, ...size });
    expect(view?.zoom).toBe(READABLE_ZOOM);
    expect(screenX(view!, 2100 + CARD_WIDTH / 2)).toBeCloseTo(size.width / 2);
    // Two rows would fit the height, but the head still pins near the top, not the middle.
    expect(screenY(view!, 0)).toBeCloseTo(TOP_INSET);
    expect(TOP_INSET).toBe(48);
  });

  it("pins the head near the top on a tall canvas too, wherever the head starts", () => {
    // 1780×1000, the user's Chrome: the regression left ~300 px of empty canvas above the head.
    const tall = { width: 1780, height: 1000 };
    const positions = new Map([["head", { x: 2100, y: -500 }]]);
    for (let i = 0; i < 15; i += 1) positions.set(`c${i}`, { x: i * 300, y: -300 });
    const view = initialViewport({ positions, ...tall });
    expect(view?.zoom).toBe(READABLE_ZOOM);
    expect(screenY(view!, -500)).toBeCloseTo(TOP_INSET);
    expect(screenX(view!, 2100 + CARD_WIDTH / 2)).toBeCloseTo(tall.width / 2);
  });

  it("puts the head's row at the top when the graph is too tall", () => {
    const positions = new Map<string, { x: number; y: number }>();
    for (let i = 0; i < 20; i += 1) positions.set(`c${i}`, { x: 0, y: i * 200 });
    const view = initialViewport({ positions, ...size });
    expect(view?.zoom).toBe(READABLE_ZOOM);
    expect(screenY(view!, 0)).toBeCloseTo(TOP_INSET);
  });

  it("stops at the graph's edge instead of showing empty canvas", () => {
    // Several roots in one row: the leftmost head is the anchor, and the graph's left edge holds.
    const positions = new Map<string, { x: number; y: number }>();
    for (let i = 0; i < 12; i += 1) positions.set(`h${i}`, { x: i * 400, y: 0 });
    const view = initialViewport({ positions, ...size });
    expect(view?.zoom).toBe(READABLE_ZOOM);
    expect(screenX(view!, 0)).toBeCloseTo(24);
  });

  it("gives nothing before the canvas has a size or with no cards", () => {
    const positions = new Map([["head", { x: 0, y: 0 }]]);
    expect(initialViewport({ positions, width: 0, height: 0 })).toBeNull();
    expect(initialViewport({ positions: new Map(), ...size })).toBeNull();
  });
});
