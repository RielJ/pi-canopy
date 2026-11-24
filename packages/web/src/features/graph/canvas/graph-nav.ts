import type { GraphEdge } from "@pi-canopy/shared/api/views";
import { getViewportForBounds } from "@xyflow/react";
import { CARD_HEIGHT, CARD_WIDTH, type Point } from "../layout/layout";

/**
 * A thread's lineage: itself, everything upstream (parents and dependencies, transitively) and
 * everything downstream (children and dependents). Siblings are not lineage.
 */
export function lineageOf(id: string, edges: Iterable<Pick<GraphEdge, "source" | "target">>) {
  const up = new Map<string, string[]>();
  const down = new Map<string, string[]>();
  for (const { source, target } of edges) {
    up.set(target, [...(up.get(target) ?? []), source]);
    down.set(source, [...(down.get(source) ?? []), target]);
  }
  const lineage = new Set([id]);
  for (const links of [up, down]) {
    const stack = [...(links.get(id) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop();
      if (next === undefined || lineage.has(next)) continue;
      lineage.add(next);
      stack.push(...(links.get(next) ?? []));
    }
  }
  return lineage;
}

export type Direction = "up" | "down" | "left" | "right";

const ARROW_KEYS: Record<string, Direction> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

export function arrowDirection(key: string): Direction | undefined {
  return ARROW_KEYS[key];
}

/** Distance along the arrow and across it, for an offset from the current card. */
const AXES: Record<Direction, (dx: number, dy: number) => [number, number]> = {
  up: (dx, dy) => [-dy, dx],
  down: (dx, dy) => [dy, dx],
  left: (dx, dy) => [-dx, dy],
  right: (dx, dy) => [dx, dy],
};

/**
 * The card an arrow key moves to: the nearest card whose top-left lies in that direction, within a
 * 45° cone either side. Distance off the axis costs double, so Down prefers the card straight below.
 */
export function nextInDirection({
  from,
  direction,
  positions,
}: {
  from: string;
  direction: Direction;
  positions: ReadonlyMap<string, Point>;
}): string | undefined {
  const origin = positions.get(from);
  if (origin === undefined) return undefined;
  let best: { id: string; score: number } | undefined;
  for (const [id, point] of positions) {
    if (id === from) continue;
    const dx = point.x - origin.x;
    const dy = point.y - origin.y;
    const [along, across] = AXES[direction](dx, dy);
    if (along <= 0 || Math.abs(across) > along) continue;
    // Off-axis distance costs more, so a card in the same row or column wins over a diagonal one.
    const score = along + 4 * Math.abs(across);
    if (best === undefined || score < best.score) best = { id, score };
  }
  return best?.id;
}

/**
 * The lowest zoom at which a card's title still reads (13 px title → about 10 px; 0.6 gave 8 px,
 * too small in the 1440×900 screenshot). The camera never places itself below it; the user can
 * still zoom out to the canvas floor.
 */
export const READABLE_ZOOM = 0.8;

/** `?focus=`'s zoom bounds: no further out than readable, and no closer than 1:1. */
export const FOCUS_ZOOM = { min: READABLE_ZOOM, max: 1, padding: "8%" } as const;

/** Screen pixels kept between the graph's edge and the canvas's edge by the opening camera. */
const EDGE_INSET = 24;

/** Screen pixels between the canvas top and the head's top edge when the graph opens zoomed in. */
export const TOP_INSET = 48;

/**
 * The opening camera, as a React Flow viewport (`translate(x, y) scale(zoom)`). A graph that fits
 * at a readable zoom is fitted whole. A wider or taller one opens at {@link READABLE_ZOOM} on its
 * head (the top card; the leftmost one when several roots share the top row): the head's top edge
 * {@link TOP_INSET} below the canvas top, even when the graph's height would fit (centring it left
 * ~300 px of empty canvas above the head at 1780×1000). Horizontally the head's lineage is centred,
 * and the camera stops at the graph's left and right edges, so it never shows empty canvas beside
 * the graph while the far side is cut off. Null until the canvas has a size, or with no cards.
 */
export function initialViewport({
  positions,
  width,
  height,
}: {
  positions: ReadonlyMap<string, Point>;
  width: number;
  height: number;
}): { x: number; y: number; zoom: number } | null {
  if (width <= 0 || height <= 0 || positions.size === 0) return null;
  let head: Point | undefined;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const point of positions.values()) {
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x + CARD_WIDTH);
    bottom = Math.max(bottom, point.y + CARD_HEIGHT);
    if (head === undefined || point.y < head.y || (point.y === head.y && point.x < head.x)) {
      head = point;
    }
  }
  if (head === undefined) return null;
  const bounds = { x: left, y: top, width: right - left, height: bottom - top };
  const fit = getViewportForBounds(bounds, width, height, 0, FOCUS_ZOOM.max, FOCUS_ZOOM.padding);
  if (fit.zoom >= READABLE_ZOOM) return fit;

  const zoom = READABLE_ZOOM;
  /** Centre the graph's width when it fits; else centre the head, within the left and right edges. */
  const span = (right - left) * zoom;
  const headCentre = width / 2 - (head.x + CARD_WIDTH / 2) * zoom;
  const x =
    span + 2 * EDGE_INSET <= width
      ? (width - span) / 2 - left * zoom
      : Math.min(EDGE_INSET - left * zoom, Math.max(width - EDGE_INSET - right * zoom, headCentre));
  // The head is the top card (`head.y === top`), so pinning it leaves no empty canvas above.
  return { x, y: TOP_INSET - head.y * zoom, zoom };
}

/**
 * Where `?focus=<id>` puts the camera: the focused card at the centre, at the zoom that fits its
 * whole lineage. Null until the canvas has a size, or when the card has no position.
 */
export function focusViewport({
  focus,
  lineage,
  positions,
  width,
  height,
}: {
  focus: string;
  lineage: ReadonlySet<string>;
  positions: ReadonlyMap<string, Point>;
  width: number;
  height: number;
}): { x: number; y: number; zoom: number } | null {
  const center = positions.get(focus);
  if (center === undefined || width <= 0 || height <= 0) return null;
  const points = [...lineage].flatMap((id) => positions.get(id) ?? []);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const bounds = {
    x,
    y,
    width: Math.max(...xs) + CARD_WIDTH - x,
    height: Math.max(...ys) + CARD_HEIGHT - y,
  };
  const { zoom } = getViewportForBounds(
    bounds,
    width,
    height,
    FOCUS_ZOOM.min,
    FOCUS_ZOOM.max,
    FOCUS_ZOOM.padding,
  );
  return { x: center.x + CARD_WIDTH / 2, y: center.y + CARD_HEIGHT / 2, zoom };
}
