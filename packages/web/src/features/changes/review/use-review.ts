import type { FeatureView } from "@pi-canopy/shared/grow/grow";
import type { TreeChangesResponse } from "@pi-canopy/shared/changes/changes";
import type { ReviewView } from "@pi-canopy/shared/review/review";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useFeatureRootActions } from "@/features/feature-roots/queries";
import { useThreadPlans } from "@/features/sync/sync-provider";
import { useRoots } from "@/features/threads/queries";
import { contractRequest } from "@/lib/api/client";
import { useRequestId } from "@/lib/use-request-id";

/** The review gate of the feature root whose changes are on screen (pi-kit RS-1 to RS-4). */
export function useReview({
  rootId,
  view,
  activityAt,
  onGrafted,
}: {
  rootId: string;
  /** Undefined: the tree has nothing to graft, or its changes are not here yet. */
  view: ReviewView | undefined;
  /** The latest activity in the tree. */
  activityAt: number;
  onGrafted: () => void;
}) {
  const client = useQueryClient();
  const requestIdFor = useRequestId();
  const feature: FeatureView | undefined = useRoots().data?.find(
    ({ id }) => id === rootId,
  )?.feature;
  const base = feature?.base ?? "base";
  const { merge } = useFeatureRootActions(rootId);
  const isProposing = useThreadPlans(rootId).some(({ state }) => state === "pending");

  const approve = useMutation({
    mutationFn: () =>
      contractRequest("approveReview", {
        params: { id: rootId },
        body: {},
        // A turn takes an approval back. Approving again is a new request, not a replay of the last.
        requestId: requestIdFor({ activityAt }),
      }),
    onSuccess: (review) =>
      client.setQueriesData<TreeChangesResponse>({ queryKey: ["treeChanges", rootId] }, (data) =>
        data === undefined ? data : { ...data, review },
      ),
  });
  const graft = () =>
    merge.mutate(feature?.mergeState ?? "none", {
      onSuccess: ({ result }) => {
        // The chat's feature bar lists the files and offers the next step.
        if (result === "conflict") toast.error(`Grafting into ${base} stopped on a conflict`);
        else toast.success(`Grafted into ${base}`);
        onGrafted();
      },
    });

  return {
    // A branch without commits has nothing to approve or graft.
    view: feature?.isEmpty ? undefined : view,
    base,
    approve,
    graft,
    isGrafting: merge.isPending,
    graftError: merge.error,
    isProposing,
  };
}

export type Review = ReturnType<typeof useReview>;
