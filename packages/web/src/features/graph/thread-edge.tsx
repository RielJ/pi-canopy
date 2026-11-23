import type { GraphEdge, ThreadStatus } from "@pi-canopy/shared";
import { BaseEdge, getBezierPath, type Edge, type EdgeProps } from "@xyflow/react";
import { useGraphState } from "@/features/sync";
import { statusTone } from "@/features/threads";
import { useStore } from "zustand";
import { cn } from "@/lib/utils";
import { edgeMatchesFilter } from "./filter";
import { useEdgeEmphasis, useGraphContext } from "./graph-context";

export type ThreadFlowEdge = Edge<{ kind: GraphEdge["kind"] }, "thread">;

/** Edge colour by the target's status (spec §6.7): four groups only, failed counts as other. */
export type EdgeTone = "running" | "attention" | "done" | "neutral";

export function edgeTone(status: ThreadStatus | undefined): EdgeTone {
  if (status === undefined) return "neutral";
  const tone = statusTone(status);
  return tone === "failed" ? "neutral" : tone;
}

const STROKE: Record<EdgeTone, string> = {
  running: "var(--status-running)",
  attention: "var(--status-attention)",
  done: "var(--status-done)",
  neutral: "var(--status-neutral)",
};

/** Parent edges solid, dependency edges dashed; running edges get a moving dash (graph.css). */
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
  const tone = useGraphState(graph, (s) => edgeTone(s.nodes.get(target)?.status));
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
  const dependency = data?.kind === "dependency";
  return (
    <BaseEdge
      id={id}
      path={path}
      className={cn(
        "thread-edge",
        dependency && "thread-edge-dependency",
        tone === "running" && "thread-edge-running",
        emphasis === "dim" && "thread-edge-dim",
      )}
      style={{ stroke: STROKE[tone], strokeWidth: emphasis === "lit" ? 2.5 : 1.5 }}
    />
  );
}
