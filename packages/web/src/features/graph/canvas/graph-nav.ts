import type { TreeEdge } from "@pi-canopy/shared/tree/tree";
import { getViewportForBounds } from "@xyflow/react";
import { CARD_HEIGHT, CARD_WIDTH, type Point } from "../layout/layout";

/**
 * A thread's lineage: itself, its ancestors and its descendants, along the drawn tree's edges
 * (thread-structure FR-G1, `treeEdges`). Siblings are not lineage.
 */
export function lineageOf(id: string, tree: Iterable<Pick<TreeEdge, "source" | "target">>) {
  const up = new Map<string, string[]>();
  const down = new Map<string, string[]>();
  for (const { source, target } of tree) {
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

/** Screen pixels between the canvas top and the head when the graph opens zoomed in. */
export const HEAD_INSET = 48;

/**
 * The opening camera, as a React Flow viewport (`translate(x, y) scale(zoom)`). A graph that fits
 * at a readable zoom is fitted whole. A larger one opens at {@link READABLE_ZOOM} on its head, the
 * leftmost card: a direction the graph fits in is centred, a graph that is too wide starts
 * {@link HEAD_INSET} from the canvas's left edge, and one that is too tall is centred on the head,
 * stopping at the graph's top and bottom edges so it never shows empty canvas on one side while the
 * other is cut off. Null until the canvas has a size, or with no cards.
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
    if (head === undefined || point.x < head.x || (point.x === head.x && point.y < head.y)) {
      head = point;
    }
  }
  if (head === undefined) return null;
  const bounds = { x: left, y: top, width: right - left, height: bottom - top };
  const fit = getViewportForBounds(bounds, width, height, 0, FOCUS_ZOOM.max, FOCUS_ZOOM.padding);
  if (fit.zoom >= READABLE_ZOOM) return fit;

  const zoom = READABLE_ZOOM;
  const spanX = (right - left) * zoom;
  const spanY = (bottom - top) * zoom;
  const fitsWide = spanX + 2 * EDGE_INSET <= width;
  const fitsTall = spanY + 2 * EDGE_INSET <= height;
  // The head is the leftmost card (`head.x === left`), so pinning it leaves no empty canvas before it.
  const baseX = (fitsWide ? (width - spanX) / 2 : HEAD_INSET) - left * zoom;
  const headCentre = height / 2 - (head.y + CARD_HEIGHT / 2) * zoom;
  const minY = height - EDGE_INSET - bottom * zoom;
  const maxY = EDGE_INSET - top * zoom;
  const baseY = fitsTall
    ? (height - spanY) / 2 - top * zoom
    : Math.min(maxY, Math.max(minY, headCentre));

  /** Each card's screen span on both axes under the base camera. */
  const cards = [...positions.values()].map((point) => ({
    x: { start: baseX + point.x * zoom, end: baseX + (point.x + CARD_WIDTH) * zoom },
    y: { start: baseY + point.y * zoom, end: baseY + (point.y + CARD_HEIGHT) * zoom },
  }));
  const headX = { start: baseX + head.x * zoom, end: baseX + (head.x + CARD_WIDTH) * zoom };
  const headY = { start: baseY + head.y * zoom, end: baseY + (head.y + CARD_HEIGHT) * zoom };

  // Up and down: only cards in the columns on screen count. The camera moves by at most one
  // card's height, past the graph's edge if need be: rows sit so close that some canvases have no
  // clean position, and a longer move would leave the head to find one.
  const nudge = CARD_HEIGHT * zoom;
  const dy = fitsTall
    ? 0
    : snapShift({
        spans: cards.filter((card) => overlaps(card.x, width)).map((card) => card.y),
        size: height,
        keep: headY,
        min: -nudge,
        max: nudge,
      });
  // Sideways: only cards in the rows now on screen count. The head may move to the canvas's left
  // edge or one more HEAD_INSET in, so the camera still opens on it.
  const dx = fitsWide
    ? 0
    : snapShift({
        spans: cards
          .filter((card) => overlaps({ start: card.y.start + dy, end: card.y.end + dy }, height))
          .map((card) => card.x),
        size: width,
        keep: headX,
        min: -HEAD_INSET,
        max: HEAD_INSET,
      });
  return { x: baseX + dx, y: baseY + dy, zoom };
}

/** A card's extent on one screen axis, in pixels. */
type Span = { start: number; end: number };

/** Screen pixels between a snapped card and the canvas edge, inside or out. */
const SNAP_GAP = 8;

/** Half a pixel of slack, so a card that ends exactly on the edge is not counted as cut. */
const EPSILON = 0.5;

function overlaps(span: Span, size: number) {
  return span.end > EPSILON && span.start < size - EPSILON;
}

/** Shown only in part: it crosses the canvas's start or end edge. */
function isCut(span: Span, size: number) {
  return (
    (span.start < -EPSILON && span.end > EPSILON) ||
    (span.start < size - EPSILON && span.end > size + EPSILON)
  );
}

/**
 * The shift along one axis that leaves the fewest cards cut at the canvas edges, then the smallest
 * move: each card is fully in or fully out. The candidates bring any card fully in (SNAP_GAP from
 * the edge) or push it SNAP_GAP out, so its ring does not show as a sliver, at either edge. A shift must stay within `min`..`max` and keep `keep`
 * (the head) fully in view; with none better, the camera stays put.
 */
function snapShift({
  spans,
  size,
  keep,
  min,
  max,
}: {
  spans: Span[];
  size: number;
  keep: Span;
  min: number;
  max: number;
}): number {
  const cutsAt = (shift: number) =>
    spans.filter((span) => isCut({ start: span.start + shift, end: span.end + shift }, size))
      .length;
  const allowed = (shift: number) =>
    shift >= min - EPSILON &&
    shift <= max + EPSILON &&
    keep.start + shift >= -EPSILON &&
    keep.end + shift <= size + EPSILON;
  let best = { shift: 0, cuts: cutsAt(0) };
  if (best.cuts === 0) return 0;
  // Every card gives candidates: fixing a cut card can mean pushing a whole one off the other side.
  for (const span of spans) {
    for (const shift of [
      SNAP_GAP - span.start,
      size - SNAP_GAP - span.end,
      -SNAP_GAP - span.end,
      size + SNAP_GAP - span.start,
    ]) {
      if (!allowed(shift)) continue;
      const cuts = cutsAt(shift);
      if (cuts < best.cuts || (cuts === best.cuts && Math.abs(shift) < Math.abs(best.shift))) {
        best = { shift, cuts };
      }
    }
  }
  return best.shift;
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
