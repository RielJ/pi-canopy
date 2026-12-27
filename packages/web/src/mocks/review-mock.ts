import { featureMergeBlocker } from "@pi-canopy/shared/grow/feature-merge";
import type { ReviewView } from "@pi-canopy/shared/review/review";
import type { TreePatchMessage } from "@pi-canopy/shared/sync/sync";
import { mockContractRoute, mockError } from "./mock-route";
import type { RootSummary } from "./root-summary";

/** The review gate of each feature root, as the server derives it (pi-kit RS-1 to RS-5). */
export function createReviewMock({
  roots,
  wait,
  onChanged,
}: {
  roots: () => readonly RootSummary[];
  wait: () => Promise<unknown>;
  onChanged: (rootId: string) => void;
}) {
  const approvedAt = new Map<string, number>();
  const viewOf = (rootId: string): ReviewView | undefined => {
    const feature = roots().find(({ id }) => id === rootId)?.feature;
    if (feature === undefined || feature.mergeState === "merged") return undefined;
    const { done, total } = feature.progress;
    if (total === 0) return undefined;
    if (featureMergeBlocker(feature.progress) !== undefined) {
      return { state: "not_ready", nodesDone: done, nodesTotal: total };
    }
    const at = approvedAt.get(rootId);
    if (at !== undefined) return { state: "approved", approvedAt: at };
    return feature.isEmpty === true ? undefined : { state: "ready_for_review" };
  };
  return {
    viewOf,
    /** The patch with each feature root's review state on its HEAD. */
    withReviews: (patch: TreePatchMessage): TreePatchMessage => ({
      ...patch,
      upsertNodes: patch.upsertNodes.map((node) => {
        const view = node.id === node.rootId ? viewOf(node.id) : undefined;
        return view === undefined ? node : { ...node, reviewState: view.state };
      }),
    }),
    handlers: [
      mockContractRoute("approveReview", async ({ params }) => {
        await wait();
        if (viewOf(params.id)?.state !== "ready_for_review") {
          return mockError({
            status: 409,
            code: "conflict",
            message: "This tree is not ready for review.",
          });
        }
        const at = Date.now();
        approvedAt.set(params.id, at);
        onChanged(params.id);
        return { state: "approved", approvedAt: at } as const;
      }),
    ],
  };
}
