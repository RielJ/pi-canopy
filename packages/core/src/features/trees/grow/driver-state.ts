/** A driver's `grow.driver`: the trees it launched and how far each one is. */
import type {
  DriverProgress,
  DriverState,
  DriverTree,
  FeatureStatus,
} from "@pi-canopy/shared/grow/grow";
import type { ThreadSummary } from "@pi-canopy/shared/threads/thread-summary";
import type { TreeRecord } from "../records/thread-records";

export type LaunchedTree = {
  readonly tree: TreeRecord;
  /** Its threads that are not archived, the head included. */
  readonly nodes: readonly Pick<ThreadSummary, "kind" | "status">[];
};

/** The head runs the feature, so it is not counted as one of its nodes. */
export function progressOf(nodes: LaunchedTree["nodes"]): DriverProgress {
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

function statusOf({ tree, nodes }: LaunchedTree): FeatureStatus {
  if (tree.closed !== null) return "done";
  const waits = nodes.some(({ status }) => status.kind === "needs_you" || status.kind === "failed");
  return waits ? "needs_you" : "running";
}

/** Takes the driver's trees oldest first. An abandoned tree is left out: it is no longer live. */
export function driverState(launched: readonly LaunchedTree[]): DriverState {
  const trees = launched
    .filter(({ tree }) => tree.closed?.outcome !== "abandoned")
    .map((entry): DriverTree => ({
      rootId: entry.tree.id,
      title: entry.tree.title,
      status: statusOf(entry),
      progress: progressOf(entry.nodes),
      waitsOn: [],
    }));
  const [feature] = trees;
  if (feature === undefined) return {};
  const { rootId, progress, status } = feature;
  return { featureRootId: rootId, progress, featureStatus: status, trees };
}
