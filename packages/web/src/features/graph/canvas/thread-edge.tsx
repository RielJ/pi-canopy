import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import { BaseEdge, type Edge, type EdgeProps } from "@xyflow/react";
import { useGraphState } from "@/features/sync/sync-provider";
import { statusTone } from "@/features/threads/status-chip";
import { useStore } from "zustand";
import { cn } from "@/lib/utils";
import { edgeMatchesFilter } from "../filter/filter";
import { useEdgeEmphasis, useGraphContext } from "./graph-context";

/** A parent edge. It carries no data: its look comes from its child card's thread. */
export type ThreadFlowEdge = Edge<Record<string, never>, "thread">;

/** Minimap colour by status (spec §6.7): four groups only, failed counts as other. */
export type EdgeTone = "running" | "attention" | "done" | "neutral";

export function edgeTone(status: ThreadStatus | undefined): EdgeTone {
  if (status === undefined) return "neutral";
  const tone = statusTone(status);
  return tone === "failed" ? "neutral" : tone;
}

/**
 * The state an edge's signal dot shows, from its child's status (thread-structure FR-G9).
 * `pending` is a thread that has not started (a hollow dot); `dropped` shows no dot.
 */
export type SignalTone =
  "building" | "running" | "attention" | "failed" | "done" | "pending" | "dropped";

const SIGNAL = {
  building: "building",
  discussing: "running",
  splitting: "running",
  completing: "running",
  checking: "running",
  needs_you: "attention",
  failed: "failed",
  done: "done",
  merged: "done",
  dropped: "dropped",
  archived: "dropped",
  queued: "pending",
  checks_queued: "pending",
  waiting: "pending",
  waiting_on_node: "pending",
  waiting_on_parent: "pending",
  waiting_on_sibling: "pending",
  behind_dep: "pending",
  ready: "pending",
  idle: "pending",
} as const satisfies Record<ThreadStatus["kind"], SignalTone>;

function signalTone(status: ThreadStatus | undefined): SignalTone {
  return status === undefined ? "pending" : SIGNAL[status.kind];
}

/**
 * React Flow centres its 6px handles on the card's borders, so `sourceX` sits 3 flow units right of
 * the parent and `targetX` 3 left of the child. The line runs from border to border.
 */
const HANDLE_OFFSET = 3;

/** How far before the card the line starts taking the child's colour, in flow units. */
const TINT = 24;

/** A gradient id that is safe in `url(#…)` whatever characters the edge id holds. */
const tintId = (id: string) => `thread-edge-tint-${id.replace(/[^\w-]/g, "_")}`;

/** Radius of the bar's two corners, in flow units. */
const CORNER = 10;

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * An org-chart path (FR-G3): a trunk right from the parent's middle to the bar halfway between the
 * columns, along the bar, then on to the child's middle. Every child of one parent sits in the
 * next column, so siblings share the trunk and the bar and a tall fan reads as one column.
 */
export function busPath(
  source: { x: number; y: number },
  target: { x: number; y: number },
  bus: number,
): string {
  const [sx, sy, tx, ty, bx] = [source.x, source.y, target.x, target.y, bus].map(round) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const dy = ty - sy;
  if (Math.abs(dy) < 0.5) return `M${sx},${sy} H${tx}`;
  const side = Math.sign(dy);
  const r = round(Math.min(CORNER, Math.abs(dy) / 2, bx - sx, tx - bx));
  return (
    `M${sx},${sy} H${round(bx - r)} Q${bx},${sy} ${bx},${round(sy + side * r)} ` +
    `V${round(ty - side * r)} Q${bx},${ty} ${round(bx + r)},${ty} H${tx}`
  );
}

/**
 * A parent edge (FR-G3, FR-G7 to FR-G9): one grey org-chart line for every edge. Over its last
 * few units the line fades into the child's status colour and meets the card's left border flush,
 * so the edge arrives in the card's colour with no mark of its own. On hover the lineage's lines
 * get brighter, draw above their siblings, and a flow runs along them; the width never changes
 * and no edge dims for a hover.
 */
export function ThreadEdge({
  id,
  target,
  source,
  sourceX,
  sourceY,
  targetX,
  targetY,
}: EdgeProps<ThreadFlowEdge>) {
  const { graph, view } = useGraphContext();
  const tone = useGraphState(graph, (s) => signalTone(s.nodes.get(target)?.status));
  const filter = useStore(view, (s) => s.filter);
  const matched = useGraphState(graph, (s) =>
    edgeMatchesFilter(s.nodes, { source, target }, filter),
  );
  const emphasis = useEdgeEmphasis(view, source, target, matched);
  const start = { x: sourceX - HANDLE_OFFSET, y: sourceY };
  const end = { x: targetX + HANDLE_OFFSET, y: targetY };
  const bus = start.x + (end.x - start.x) / 2;
  const path = busPath(start, end, bus);
  const lit = emphasis === "lit";
  const dim = emphasis === "dim";
  const gradient = tintId(id);
  const from = round(end.x - Math.min(TINT, end.x - bus));
  return (
    <g
      className={cn(
        "thread-edge-tint",
        lit && "thread-edge-lit",
        dim && "thread-edge-dim",
        tone === "dropped" && "thread-edge-dropped",
      )}
      data-tone={tone}
    >
      <defs>
        <linearGradient
          id={gradient}
          gradientUnits="userSpaceOnUse"
          x1={from}
          y1={round(end.y)}
          x2={round(end.x)}
          y2={round(end.y)}
        >
          <stop offset="0" className="thread-edge-tint-from" />
          <stop offset="1" className="thread-edge-tint-to" />
        </linearGradient>
      </defs>
      <BaseEdge
        id={id}
        path={path}
        className={cn(
          "thread-edge",
          lit && "thread-edge-lit",
          dim && "thread-edge-dim",
          tone === "dropped" && "thread-edge-dropped",
        )}
        data-tone={tone}
        style={{ stroke: `url(#${gradient})` }}
      />
      {lit ? <path d={path} className="thread-edge-flow" /> : null}
    </g>
  );
}
