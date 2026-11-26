import type { Point } from "../layout/layout";

/** Corner radius of a routed edge's bends, in flow units. */
export const BEND_RADIUS = 8;

/**
 * An SVG path along an ELK route (thread-structure FR-G3): straight runs joined by rounded
 * corners. A corner's radius shrinks to half its shorter run, so short jogs stay inside the route.
 */
export function routePath(points: readonly Point[], radius = BEND_RADIUS): string {
  const [first, ...rest] = points;
  if (first === undefined) return "";
  const parts = [`M ${first.x} ${first.y}`];
  for (let i = 0; i < rest.length; i += 1) {
    const corner = rest[i];
    const previous = points[i];
    const next = rest[i + 1];
    if (corner === undefined || previous === undefined) continue;
    if (next === undefined) {
      parts.push(`L ${corner.x} ${corner.y}`);
      continue;
    }
    const r = Math.min(radius, distance(previous, corner) / 2, distance(corner, next) / 2);
    const before = toward(corner, previous, r);
    const after = toward(corner, next, r);
    parts.push(`L ${before.x} ${before.y}`, `Q ${corner.x} ${corner.y} ${after.x} ${after.y}`);
  }
  return parts.join(" ");
}

function distance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** The point `length` along the line from `from` toward `to`. */
function toward(from: Point, to: Point, length: number): Point {
  const total = distance(from, to);
  if (total === 0) return from;
  const t = length / total;
  return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
}
