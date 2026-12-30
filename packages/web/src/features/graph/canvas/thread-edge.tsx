import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import { BaseEdge, type Edge, type EdgeProps } from "@xyflow/react";
import { useGraphState } from "@/features/sync/sync-provider";
import { statusTone } from "@/features/threads/status-chip";
import { useStore } from "zustand";
import { cn } from "@/lib/utils";
import { edgeMatchesFilter } from "../filter/filter";
import { ROW_GAP } from "../layout/layout";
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
  blocked: "attention",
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
  waiting_on_command: "pending",
  waiting_on_sibling: "pending",
  behind_dep: "pending",
  ready: "pending",
  idle: "pending",
} as const satisfies Record<ThreadStatus["kind"], SignalTone>;

function signalTone(status: ThreadStatus | undefined): SignalTone {
  return status === undefined ? "pending" : SIGNAL[status.kind];
}

/**
 * React Flow centres its 6px target handle on the card's top border, so `targetY` sits 3 flow
 * units above the card. The line ends on the border itself.
 */
const HANDLE_OFFSET = 3;

/** How far above the card the line starts taking the child's colour, in flow units. */
const TINT = 24;

/** A gradient id that is safe in `url(#…)` whatever characters the edge id holds. */
const tintId = (id: string) => `thread-edge-tint-${id.replace(/[^\w-]/g, "_")}`;

/** Radius of the bar's two corners, in flow units. */
const CORNER = 10;

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * An org-chart path (FR-G3): a trunk down from the parent's bottom centre to the bar in the gap
 * below its row, along the bar, then a drop to the child, past other rows when a wait put the
 * child further down. So siblings share the trunk and the bar and a wide fan reads as one row.
 */
export function busPath(
  source: { x: number; y: number },
  target: { x: number; y: number },
  bus: number,
): string {
  const [sx, sy, tx, ty, by] = [source.x, source.y, target.x, target.y, bus].map(round) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const dx = tx - sx;
  if (Math.abs(dx) < 0.5) return `M${sx},${sy} V${ty}`;
  const side = Math.sign(dx);
  const r = round(Math.min(CORNER, Math.abs(dx) / 2, by - sy, ty - by));
  return (
    `M${sx},${sy} V${round(by - r)} Q${sx},${by} ${round(sx + side * r)},${by} ` +
    `H${round(tx - side * r)} Q${tx},${by} ${tx},${round(by + r)} V${ty}`
  );
}

/**
 * A parent edge (FR-G3, FR-G7 to FR-G9): one grey org-chart line for every edge. Over its last
 * few units the drop fades into the child's status colour and meets the card's top border flush,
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
  const end = { x: targetX, y: targetY + HANDLE_OFFSET };
  const bus = sourceY + Math.min(targetY - sourceY, ROW_GAP) / 2;
  const path = busPath({ x: sourceX, y: sourceY }, end, bus);
  const lit = emphasis === "lit";
  const dim = emphasis === "dim";
  const gradient = tintId(id);
  const from = round(end.y - Math.min(TINT, end.y - bus));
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
          x1={round(end.x)}
          y1={from}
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
