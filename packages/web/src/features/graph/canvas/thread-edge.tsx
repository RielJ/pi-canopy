import type { GraphEdge } from "@pi-canopy/shared/api/views";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { BaseEdge, getBezierPath, type Edge, type EdgeProps } from "@xyflow/react";
import { useGraphState } from "@/features/sync/sync-provider";
import { statusTone } from "@/features/threads/status-chip";
import { useStore } from "zustand";
import { cn } from "@/lib/utils";
import { edgeMatchesFilter } from "../filter/filter";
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

/**
 * Parent edges are solid and take the target's status colour; a running target gets a moving
 * dash (graph.css). Dependency edges are always a grey dash, so they never read as a status.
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
  const dependency = data?.kind === "dependency";
  const tone = useGraphState(graph, (s) =>
    dependency ? "neutral" : edgeTone(s.nodes.get(target)?.status),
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
