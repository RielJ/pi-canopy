import { contractRequest } from "@/lib/api/client";
import type { HarnessId } from "@pi-canopy/shared/harness";
import { errorMessage } from "@/lib/api/errors";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { START_BUILD_TEXT, type RunSettingsBody } from "./run-settings";

/**
 * GET /models?harness=: what the model picker offers. Changes only when the server's config
 * does. A thread's picker takes pi's list; a Terminal tab asks for its own harness. With a
 * `projectId`, the list has the models that project's own extensions add.
 */
export function useModels({
  harness = "pi",
  projectId,
  enabled,
}: {
  harness?: HarnessId;
  projectId?: string | undefined;
  enabled: boolean;
}) {
  return useQuery({
    queryKey: ["models", harness, projectId],
    queryFn: ({ signal }) =>
      contractRequest("listModels", {
        query: { harness, ...(projectId === undefined ? {} : { projectId }) },
        signal,
      }),
    enabled,
    staleTime: 5 * 60_000,
  });
}

/**
 * PATCH /threads/:id with the Run settings panel's changes. The thread list carries the settings
 * (the header subline and the composer read them there), so it refetches on success.
 */
export function usePatchRunSettings(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["runSettings", threadId],
    mutationFn: ({ requestId, ...body }: RunSettingsBody & { requestId: string }) =>
      contractRequest("patchThread", { params: { id: threadId }, body, requestId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["threads"] }),
    onError: (error) =>
      toast.error("Couldn't save the run settings", { description: errorMessage(error) }),
  });
}

/**
 * Start build (W10.3): PATCH what changed (when anything did), then send `Start.` in build mode,
 * which records the mode change. Each request has its own `requestId`, so a retry after a failed
 * send repeats the PATCH as a no-op on the server.
 */
export function useStartBuild(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["startBuild", threadId],
    mutationFn: async ({
      body,
      patchRequestId,
      sendRequestId,
    }: {
      body: RunSettingsBody | undefined;
      patchRequestId: string;
      sendRequestId: string;
    }) => {
      if (body !== undefined) {
        await contractRequest("patchThread", {
          params: { id: threadId },
          body,
          requestId: patchRequestId,
        });
      }
      return contractRequest("sendMessage", {
        params: { id: threadId },
        body: { text: START_BUILD_TEXT, mode: "build" },
        requestId: sendRequestId,
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["threads"] }),
    onError: (error) =>
      toast.error("Couldn't start the build", { description: errorMessage(error) }),
  });
}
