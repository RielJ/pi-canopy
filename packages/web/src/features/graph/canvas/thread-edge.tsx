import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { BaseEdge, getBezierPath, type Edge, type EdgeProps } from "@xyflow/react";
import { useGraphState } from "@/features/sync/sync-provider";
import { statusTone } from "@/features/threads/status-chip";
import { useStore } from "zustand";
import { cn } from "@/lib/utils";
import { edgeMatchesFilter } from "../filter/filter";
import type { Point } from "../layout/layout";
import { routePath } from "./edge-path";
import { useEdgeEmphasis, useGraphContext } from "./graph-context";

/** A parent edge. `route` is ELK's route for it; an edge without one is drawn as a bezier. */
export type ThreadFlowEdge = Edge<{ route?: readonly Point[] | undefined }, "thread">;

/** Minimap colour by status (spec §6.7): four groups only, failed counts as other. */
export type EdgeTone = "running" | "attention" | "done" | "neutral";

export function edgeTone(status: ThreadStatus | undefined): EdgeTone {
  if (status === undefined) return "neutral";
  const tone = statusTone(status);
  return tone === "failed" ? "neutral" : tone;
}

/**
 * An edge's colour by its child's status (thread-structure FR-G9): the accent when the child
 * needs you, the running colour while it works, and the default edge colour otherwise.
 */
export type StrokeTone = "attention" | "running" | "neutral";

export function strokeTone(status: ThreadStatus | undefined): StrokeTone {
  const tone = edgeTone(status);
  return tone === "attention" || tone === "running" ? tone : "neutral";
}

const STROKE: Record<StrokeTone, string> = {
  attention: "var(--status-attention)",
  running: "var(--status-running)",
  neutral: "var(--graph-edge)",
};

/** Arrowhead size at a sub-head edge's parent end, in flow units. */
const ARROW = { half: 4, length: 7 };

/**
 * A parent edge along its ELK route (FR-G3). An edge from a Discuss parent to a Discuss child (a
 * sub-head) is dashed, with an arrowhead at the parent and a slow flow toward it (FR-G8). Every
 * other edge is solid. On hover the lineage's edges get brighter and thicker and a flow runs
 * along them (FR-G7); no edge dims for a hover.
 */
export function ThreadEdge({
  id,
  target,
  source,
  data,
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
  const route = data?.route;
  const path =
    route === undefined
      ? getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition })[0]
      : routePath(route);
  const start = route?.[0] ?? { x: sourceX, y: sourceY };
  const lit = emphasis === "lit";
  const stroke = lit ? `color-mix(in oklab, ${STROKE[tone]} 70%, var(--foreground))` : STROKE[tone];
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        className={cn(
          "thread-edge",
          subHead && "thread-edge-subhead",
          lit && "thread-edge-lit",
          emphasis === "dim" && "thread-edge-dim",
        )}
        data-tone={tone}
        style={{ stroke, strokeWidth: lit ? 2.5 : 1.5 }}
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
