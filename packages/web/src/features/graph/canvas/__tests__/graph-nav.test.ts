import { describe, expect, it } from "vitest";
import { graphEdge } from "@/mocks/graph-mock";
import {
  focusViewport,
  initialViewport,
  lineageOf,
  nextInDirection,
  READABLE_ZOOM,
  TOP_INSET,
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

  it("opens a wide root at a readable zoom on its head", () => {
    // One head over 15 children: fitting all of them needs about 0.3.
    const positions = new Map([["head", { x: 2100, y: 0 }]]);
    for (let i = 0; i < 15; i += 1) positions.set(`c${i}`, { x: i * 300, y: 200 });
    const view = initialViewport({ positions, ...size });
    expect(view?.zoom).toBe(READABLE_ZOOM);
    // Centred on the head, give or take the snap that keeps edge cards whole.
    const headCentre = screenX(view!, 2100 + CARD_WIDTH / 2);
    expect(Math.abs(headCentre - size.width / 2)).toBeLessThanOrEqual(
      (CARD_WIDTH * READABLE_ZOOM) / 2,
    );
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
    const headCentre = screenX(view!, 2100 + CARD_WIDTH / 2);
    expect(Math.abs(headCentre - tall.width / 2)).toBeLessThanOrEqual(
      (CARD_WIDTH * READABLE_ZOOM) / 2,
    );
  });

  it("puts the head's row at the top when the graph is too tall", () => {
    const positions = new Map<string, { x: number; y: number }>();
    for (let i = 0; i < 20; i += 1) positions.set(`c${i}`, { x: 0, y: i * 200 });
    const view = initialViewport({ positions, ...size });
    expect(view?.zoom).toBe(READABLE_ZOOM);
    // Near the top: the snap lifts it a little so the bottom card is not cut part-way.
    expect(screenY(view!, 0)).toBeGreaterThanOrEqual(0);
    expect(screenY(view!, 0)).toBeLessThanOrEqual(TOP_INSET);
    expect(cutCards(view!, positions, size)).toEqual([]);
  });

  it("stops near the graph's edge, passing it by at most one card to keep cards whole", () => {
    // Several roots in one row: the leftmost head is the anchor. At the edge (24 px) the fifth card
    // would be cut at the right, so the camera moves past the edge by less than one card.
    const positions = new Map<string, { x: number; y: number }>();
    for (let i = 0; i < 12; i += 1) positions.set(`h${i}`, { x: i * 400, y: 0 });
    const view = initialViewport({ positions, ...size });
    expect(view?.zoom).toBe(READABLE_ZOOM);
    expect(screenX(view!, 0)).toBeGreaterThanOrEqual(24);
    expect(screenX(view!, 0)).toBeLessThanOrEqual(24 + CARD_WIDTH * READABLE_ZOOM);
    expect(cutCards(view!, positions, size)).toEqual([]);
  });

  it("stays at the graph's edge when that already leaves no card cut", () => {
    const positions = new Map<string, { x: number; y: number }>();
    for (let i = 0; i < 12; i += 1) positions.set(`h${i}`, { x: i * 350, y: 0 });
    // 350 × 0.8 = 280 px a card: from 24 px the edge at 1400 falls in the gap after the fifth.
    const view = initialViewport({ positions, ...size });
    expect(screenX(view!, 0)).toBeCloseTo(24);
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
    // Like the mock's All roots row at 1440: centring the head cut c1 and c6 at the sides and the
    // d row at the bottom.
    const canvas = { width: 1300, height: 650 };
    const positions = new Map([["head", { x: 1100, y: 0 }]]);
    for (let i = 0; i < 8; i += 1) positions.set(`c${i}`, { x: i * 330, y: 200 });
    for (let i = 0; i < 6; i += 1) positions.set(`d${i}`, { x: i * 330, y: 700 });
    const view = initialViewport({ positions, ...canvas });
    expect(view?.zoom).toBe(READABLE_ZOOM);
    expect(cutCards(view!, positions, canvas)).toEqual([]);
    // The head stays fully in view, near the top.
    expect(screenX(view!, 1100)).toBeGreaterThanOrEqual(0);
    expect(screenX(view!, 1100 + CARD_WIDTH)).toBeLessThanOrEqual(canvas.width);
    expect(screenY(view!, 0)).toBeGreaterThanOrEqual(0);
    expect(screenY(view!, 0)).toBeLessThanOrEqual(2 * TOP_INSET);
  });

  it("gives nothing before the canvas has a size or with no cards", () => {
    const positions = new Map([["head", { x: 0, y: 0 }]]);
    expect(initialViewport({ positions, width: 0, height: 0 })).toBeNull();
    expect(initialViewport({ positions: new Map(), ...size })).toBeNull();
  });
});
