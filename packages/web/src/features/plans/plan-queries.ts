import { contractRequest } from "@/lib/api/client";
import { apiErrorCode, errorMessage } from "@/lib/api/errors";
import type { PlanBranchInput } from "@pi-canopy/shared/contract/plans/plan";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

/**
 * Plan actions (W12.2). None is optimistic: the card changes when the server pushes
 * `thread.plans`. Every failure shows as a toast.
 */

function failed(action: string) {
  return (error: unknown) => {
    // Launched from another tab: the push brings the launched card, so this is not an error.
    if (apiErrorCode(error) === "plan_launched") {
      toast.info("This plan was already launched");
      return;
    }
    toast.error(`Couldn't ${action}`, { description: errorMessage(error) });
  };
}

/**
 * POST /plans/:id/launch. The caller keeps one `requestId` per card, so a retry of the same
 * Launch gets the first result. Success refetches the roots list.
 */
export function useLaunchPlan(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["launchPlan", planId],
    // W12.6: `confirmedWarnings` are the warnings the card showed; the server refuses a Launch that
    // leaves out one it computes now.
    mutationFn: ({
      requestId,
      confirmedWarnings,
    }: {
      requestId: string;
      confirmedWarnings: readonly string[];
    }) =>
      contractRequest("launchPlan", {
        params: { id: planId },
        body: confirmedWarnings.length === 0 ? {} : { confirmedWarnings: [...confirmedWarnings] },
        requestId,
      }),
    // Launch can promote the HEAD to a new root; no sync frame tells the roots list.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["roots"] }),
    onError: failed("launch the plan"),
  });
}

/** POST /plans/:id/discard. */
export function useDiscardPlan(planId: string) {
  return useMutation({
    mutationKey: ["discardPlan", planId],
    mutationFn: () => contractRequest("discardPlan", { params: { id: planId }, body: {} }),
    onError: failed("discard the plan"),
  });
}

/** POST /plans/:id/restore. */
export function useRestorePlan(planId: string) {
  return useMutation({
    mutationKey: ["restorePlan", planId],
    mutationFn: () => contractRequest("restorePlan", { params: { id: planId }, body: {} }),
    onError: failed("restore the plan"),
  });
}

/** PUT /plans/:id: Save in the plan editor. */
export function useUpdatePlan(planId: string) {
  return useMutation({
    mutationKey: ["updatePlan", planId],
    mutationFn: (branches: readonly PlanBranchInput[]) =>
      contractRequest("updatePlan", { params: { id: planId }, body: { branches: [...branches] } }),
    onError: failed("save the plan"),
  });
}
