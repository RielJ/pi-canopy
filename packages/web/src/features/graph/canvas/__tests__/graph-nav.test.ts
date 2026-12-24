import { describe, expect, it } from "vitest";
import { graphEdge } from "@/mocks/graph-mock";
import {
  focusViewport,
  HEAD_INSET,
  initialViewport,
  lineageOf,
  nextInDirection,
  READABLE_ZOOM,
} from "../graph-nav";
import { CARD_HEIGHT, CARD_WIDTH } from "../../layout/layout";

describe("lineageOf", () => {
  // The drawn tree: a → b → d, a → c, and e waits on b so it hangs under b (b → e).
  const tree = [
    graphEdge("parent", "a", "b"),
    graphEdge("parent", "b", "d"),
    graphEdge("parent", "a", "c"),
    graphEdge("dependency", "b", "e"),
  ];

  it("takes ancestors and descendants through the tree's edges", () => {
    expect([...lineageOf("b", tree)].toSorted()).toEqual(["a", "b", "d", "e"]);
    expect([...lineageOf("e", tree)].toSorted()).toEqual(["a", "b", "e"]);
  });

  it("leaves out siblings", () => {
    expect([...lineageOf("d", tree)].toSorted()).toEqual(["a", "b", "d"]);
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

  it("opens a tall root at a readable zoom on its head", () => {
    // One head beside 15 children: fitting all of them needs about 0.4.
    const positions = new Map([["head", { x: 0, y: 812 }]]);
    for (let i = 0; i < 15; i += 1) positions.set(`c${i}`, { x: 308, y: i * 116 });
    const view = initialViewport({ positions, ...size });
    expect(view?.zoom).toBe(READABLE_ZOOM);
    // Two columns fit the width, so they are centred across it.
    expect(screenX(view!, 0)).toBeCloseTo(size.width - screenX(view!, 308 + CARD_WIDTH));
    // Centred on the head, give or take the snap that keeps edge cards whole. No position is clean
    // on this canvas, and the camera must not run to the graph's end to find one.
    const headCentre = screenY(view!, 812 + CARD_HEIGHT / 2);
    expect(Math.abs(headCentre - size.height / 2)).toBeLessThanOrEqual(CARD_HEIGHT * READABLE_ZOOM);
  });

  it("starts at the head when the graph is too wide, wherever the head starts", () => {
    const positions = new Map<string, { x: number; y: number }>();
    for (let i = 0; i < 12; i += 1) positions.set(`c${i}`, { x: i * 308 - 500, y: 0 });
    const view = initialViewport({ positions, ...size });
    expect(view?.zoom).toBe(READABLE_ZOOM);
    expect(HEAD_INSET).toBe(48);
    // The snap moves it by at most one inset so the last card on screen is whole.
    expect(screenX(view!, -500)).toBeGreaterThanOrEqual(0);
    expect(screenX(view!, -500)).toBeLessThanOrEqual(2 * HEAD_INSET);
    // One row fits the height, so it is centred down it.
    expect(screenY(view!, CARD_HEIGHT / 2)).toBeCloseTo(size.height / 2);
  });

  it("stops near the graph's top edge, passing it by at most one card to keep cards whole", () => {
    // The head sits beside the first of many rows: centring it would leave half the canvas empty.
    const positions = new Map([["head", { x: 0, y: 0 }]]);
    for (let i = 0; i < 20; i += 1) positions.set(`c${i}`, { x: 308, y: i * 116 });
    const view = initialViewport({ positions, ...size });
    expect(view?.zoom).toBe(READABLE_ZOOM);
    expect(screenY(view!, 0)).toBeGreaterThanOrEqual(0);
    expect(screenY(view!, 0)).toBeLessThanOrEqual(24 + CARD_HEIGHT * READABLE_ZOOM);
    expect(cutCards(view!, positions, size)).toEqual([]);
  });

  /** Cards that show only part of their width or height at a canvas edge. */
  const cutCards = (
    view: { x: number; y: number; zoom: number },
    positions: Map<string, { x: number; y: number }>,
    canvas: { width: number; height: number },
  ) => {
    const cut = (start: number, end: number, size: number) =>
      (start < -0.5 && end > 0.5) || (start < size - 0.5 && end > size + 0.5);
    const shown = (start: number, end: number, size: number) => end > 0 && start < size;
    return [...positions].flatMap(([id, point]) => {
      const left = screenX(view, point.x);
      const right = screenX(view, point.x + CARD_WIDTH);
      const top = screenY(view, point.y);
      const bottom = screenY(view, point.y + CARD_HEIGHT);
      if (!shown(left, right, canvas.width) || !shown(top, bottom, canvas.height)) return [];
      return cut(left, right, canvas.width) || cut(top, bottom, canvas.height) ? [id] : [];
    });
  };

  it("snaps the opening camera so no card is cut part-way at an edge", () => {
    const canvas = { width: 1300, height: 650 };
    const positions = new Map([["head", { x: 0, y: 500 }]]);
    for (let i = 0; i < 10; i += 1) positions.set(`c${i}`, { x: 330, y: i * 116 });
    for (let i = 0; i < 10; i += 1) positions.set(`d${i}`, { x: 1300, y: i * 116 });
    for (let i = 0; i < 10; i += 1) positions.set(`e${i}`, { x: 1700, y: i * 116 });
    const view = initialViewport({ positions, ...canvas });
    expect(view?.zoom).toBe(READABLE_ZOOM);
    expect(cutCards(view!, positions, canvas)).toEqual([]);
    // The head stays fully in view, near the left edge.
    expect(screenX(view!, 0)).toBeGreaterThanOrEqual(0);
    expect(screenX(view!, 0)).toBeLessThanOrEqual(2 * HEAD_INSET);
    expect(screenY(view!, 500)).toBeGreaterThanOrEqual(0);
    expect(screenY(view!, 500 + CARD_HEIGHT)).toBeLessThanOrEqual(canvas.height);
  });

  it("gives nothing before the canvas has a size or with no cards", () => {
    const positions = new Map([["head", { x: 0, y: 0 }]]);
    expect(initialViewport({ positions, width: 0, height: 0 })).toBeNull();
    expect(initialViewport({ positions: new Map(), ...size })).toBeNull();
  });
});
