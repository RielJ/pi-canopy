import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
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
  | "building"
  | "running"
  | "attention"
  | "failed"
  | "done"
  | "pending"
  | "dropped";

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

/** The signal dot's fill. The same colours as the card outlines (FR-G9a). */
const DOT: Record<Exclude<SignalTone, "pending" | "dropped">, string> = {
  building: "var(--status-building)",
  running: "var(--status-running)",
  attention: "var(--primary)",
  failed: "var(--status-failed)",
  done: "var(--status-done)",
};

/** How far above the child card the line stops and the dot sits, in flow units. */
const DOT_GAP = 7;

/** Radius of the bar's two corners, in flow units. */
const CORNER = 10;

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * An org-chart path (FR-G3): a trunk down from the parent's bottom centre to the bar halfway
 * between the rows, along the bar, then a drop to the child. Every child of one parent sits in
 * the next row, so siblings share the trunk and the bar and a wide fan reads as one row.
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
 * A parent edge (FR-G3, FR-G7 to FR-G9): one grey org-chart line for every edge, whatever the
 * state. The child's state sits in one dot where the line meets the child, so the cards stay the
 * loudest thing. On hover the lineage's lines get brighter and thicker, draw above their
 * siblings, and a flow runs along them; no edge dims for a hover.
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
  const end = { x: targetX, y: targetY - DOT_GAP };
  const path = busPath({ x: sourceX, y: sourceY }, end, sourceY + (targetY - sourceY) / 2);
  const lit = emphasis === "lit";
  const dim = emphasis === "dim";
  return (
    <>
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
      />
      {lit ? <path d={path} className="thread-edge-flow" /> : null}
      <SignalDot tone={tone} x={end.x} y={end.y} dim={dim} />
    </>
  );
}

function SignalDot({ tone, x, y, dim }: { tone: SignalTone; x: number; y: number; dim: boolean }) {
  if (tone === "dropped") return null;
  const className = cn("thread-edge-dot", dim && "thread-edge-dim");
  if (tone === "pending") {
    return <circle className={className} data-tone={tone} cx={x} cy={y} r={3.25} />;
  }
  return (
    <>
      {tone === "attention" ? (
        <circle
          className={cn("thread-edge-ring", dim && "thread-edge-dim")}
          cx={x}
          cy={y}
          r={6.5}
        />
      ) : null}
      <circle
        className={cn(
          className,
          (tone === "building" || tone === "running") && "thread-edge-pulse",
        )}
        data-tone={tone}
        cx={x}
        cy={y}
        r={3.5}
        style={{ fill: DOT[tone] }}
      />
    </>
  );
}
