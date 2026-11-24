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

/** `?focus=`'s zoom bounds: the canvas floor, and no closer than 1:1. */
export const FOCUS_ZOOM = { min: 0.1, max: 1, padding: "8%" } as const;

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
