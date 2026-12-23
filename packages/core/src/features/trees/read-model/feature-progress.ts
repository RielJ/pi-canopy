/** How far a feature's nodes are. */
import type { DriverProgress } from "@pi-canopy/shared/grow/grow";
import type { ThreadSummary } from "@pi-canopy/shared/threads/thread-summary";

/** The head runs the feature, so it is not counted as one of its nodes. */
export function progressOf(
  nodes: readonly Pick<ThreadSummary, "kind" | "status">[],
): DriverProgress {
  const kinds = nodes.filter(({ kind }) => kind !== "head").map(({ status }) => status.kind);
  const count = (kind: (typeof kinds)[number]) => kinds.filter((each) => each === kind).length;
  const dropped = count("dropped");
  return {
    done: count("done"),
    total: kinds.length - dropped,
    needsYou: count("needs_you"),
    ...(dropped === 0 ? {} : { dropped }),
  };
}
