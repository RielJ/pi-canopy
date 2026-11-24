import { apiRequest, errorMessage } from "@/lib/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { RunSettingsBody } from "./run-settings";

/** GET /models: what the model picker offers. Changes only when the server's config does. */
export function useModels({ enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: ["models"],
    queryFn: ({ signal }) => apiRequest("listModels", { signal }),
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
      apiRequest("patchThread", { params: { id: threadId }, body, requestId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["threads"] }),
    onError: (error) =>
      toast.error("Couldn't save the run settings", { description: errorMessage(error) }),
  });
}
