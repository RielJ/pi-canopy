import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { BaseEdge, getBezierPath, type Edge, type EdgeProps } from "@xyflow/react";
import { useGraphState } from "@/features/sync/sync-provider";
import { statusTone } from "@/features/threads/status-chip";
import { useStore } from "zustand";
import { cn } from "@/lib/utils";
import { edgeMatchesFilter } from "../filter/filter";
import { useEdgeEmphasis, useGraphContext } from "./graph-context";

/** A parent edge. It carries no data: its look comes from its two cards' threads. */
export type ThreadFlowEdge = Edge<Record<string, never>, "thread">;

/** Minimap colour by status (spec §6.7): four groups only, failed counts as other. */
export type EdgeTone = "running" | "attention" | "done" | "neutral";

export function edgeTone(status: ThreadStatus | undefined): EdgeTone {
  if (status === undefined) return "neutral";
  const tone = statusTone(status);
  return tone === "failed" ? "neutral" : tone;
}

/**
 * An edge's colour by its child's status (thread-structure FR-G9): the accent when the child
 * needs you, the Building colour while it builds, the running colour while it otherwise works,
 * and the default edge colour otherwise.
 */
export type StrokeTone = "attention" | "building" | "running" | "neutral";

export function strokeTone(status: ThreadStatus | undefined): StrokeTone {
  if (status?.kind === "building") return "building";
  const tone = edgeTone(status);
  return tone === "attention" || tone === "running" ? tone : "neutral";
}

const STROKE: Record<StrokeTone, string> = {
  // The same primary colour as the Needs-you card outline it leads into.
  attention: "var(--primary)",
  building: "var(--status-building)",
  running: "var(--status-running)",
  neutral: "var(--graph-edge)",
};

/** Arrowhead size at a sub-head edge's parent end, in flow units. */
const ARROW = { half: 4, length: 7 };

/** A solid edge's width at the parent and at the child, in flow units: thick to thin, like a branch. */
const TAPER = { normal: { from: 4.5, to: 1 }, lit: { from: 6, to: 1.6 } };

/** Points along the taper's centre line. Enough for a smooth outline at any zoom the graph allows. */
const TAPER_STEPS = 24;

const CUBIC =
  /^M\s*(-?[\d.]+)[\s,]+(-?[\d.]+)\s*C\s*(-?[\d.]+)[\s,]+(-?[\d.]+)\s+(-?[\d.]+)[\s,]+(-?[\d.]+)\s+(-?[\d.]+)[\s,]+(-?[\d.]+)\s*$/;

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * The filled outline of a cubic bezier `path` (`M x,y C x,y x,y x,y`, as `getBezierPath` returns)
 * that is `from` wide at its start and `to` wide at its end. Points go down the left side and back
 * up the right. A path of any other shape draws nothing.
 */
export function taperOutline(path: string, width: { from: number; to: number }): string {
  const m = CUBIC.exec(path);
  if (m === null) return "";
  const [x0, y0, x1, y1, x2, y2, x3, y3] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const left: string[] = [];
  const right: string[] = [];
  for (let i = 0; i <= TAPER_STEPS; i++) {
    const t = i / TAPER_STEPS;
    const u = 1 - t;
    const x = u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
    const y = u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
    const dx = 3 * u * u * (x1 - x0) + 6 * u * t * (x2 - x1) + 3 * t * t * (x3 - x2);
    const dy = 3 * u * u * (y1 - y0) + 6 * u * t * (y2 - y1) + 3 * t * t * (y3 - y2);
    const length = Math.hypot(dx, dy) || 1;
    const half = (width.from + (width.to - width.from) * t) / 2;
    const nx = (-dy / length) * half;
    const ny = (dx / length) * half;
    left.push(`${round(x + nx)},${round(y + ny)}`);
    right.push(`${round(x - nx)},${round(y - ny)}`);
  }
  const [first, ...rest] = [...left, ...right.reverse()];
  return `M${first} ${rest.map((point) => `L${point}`).join(" ")} Z`;
}

/** A solid edge's filled branch, or "" for a dashed one: a dash pattern can't follow a taper. */
function branchOutline(edge: { path: string; subHead: boolean; tone: StrokeTone; lit: boolean }) {
  if (edge.subHead || edge.tone === "building") return "";
  return taperOutline(edge.path, edge.lit ? TAPER.lit : TAPER.normal);
}

/**
 * A parent edge: a curve from the parent card's bottom centre to the child card's top centre
 * (FR-G3). An edge from a Discuss parent to a Discuss child (a
 * sub-head) is dashed, with an arrowhead at the parent and a slow flow toward it (FR-G8). An edge
 * into a Building child carries a dash that runs from parent to child (FR-G9). Every other edge
 * is a solid branch that tapers from the parent down to the child. On hover the lineage's edges get brighter and thicker and a flow runs
 * along them (FR-G7); no edge dims for a hover.
 */
export function ThreadEdge({
  id,
  target,
  source,
  sourceX,
  sourceY,
  sourcePosition,
  targetX,
  targetY,
  targetPosition,
}: EdgeProps<ThreadFlowEdge>) {
  const { graph, view } = useGraphContext();
  const tone = useGraphState(graph, (s) => strokeTone(s.nodes.get(target)?.status));
  const subHead = useGraphState(
    graph,
    (s) => s.nodes.get(source)?.mode === "discuss" && s.nodes.get(target)?.mode === "discuss",
  );
  const filter = useStore(view, (s) => s.filter);
  const matched = useGraphState(graph, (s) =>
    edgeMatchesFilter(s.nodes, { source, target }, filter),
  );
  const emphasis = useEdgeEmphasis(view, source, target, matched);
  const [path] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });
  const start = { x: sourceX, y: sourceY };
  const lit = emphasis === "lit";
  const stroke = lit ? `color-mix(in oklab, ${STROKE[tone]} 70%, var(--foreground))` : STROKE[tone];
  const outline = branchOutline({ path, subHead, tone, lit });
  return (
    <>
      {outline === "" ? null : (
        <path
          d={outline}
          className={cn("thread-edge-taper", emphasis === "dim" && "thread-edge-dim")}
          style={{ fill: stroke }}
        />
      )}
      <BaseEdge
        id={id}
        path={path}
        className={cn(
          "thread-edge",
          subHead && "thread-edge-subhead",
          tone === "building" && "thread-edge-building",
          lit && "thread-edge-lit",
          emphasis === "dim" && "thread-edge-dim",
        )}
        data-tone={tone}
        // Under a taper the stroke only keeps the hit area and the hover width; the fill draws it.
        style={{ stroke: outline === "" ? stroke : "transparent", strokeWidth: lit ? 2.5 : 1.5 }}
      />
      {lit ? <path d={path} className="thread-edge-flow" style={{ stroke }} /> : null}
      {subHead ? (
        <path
          className={cn("thread-edge-arrow", emphasis === "dim" && "thread-edge-dim")}
          d={`M ${start.x} ${start.y} L ${start.x - ARROW.half} ${start.y + ARROW.length} L ${start.x + ARROW.half} ${start.y + ARROW.length} Z`}
          style={{ fill: stroke }}
        />
      ) : null}
    </>
  );
}
