import { projectsKey } from "@/features/settings/queries";
import { apiRequest } from "@/lib/api/client";
import type { AddProjectRequest } from "@pi-canopy/shared/api/endpoints";
import { useMutation, useQueryClient } from "@tanstack/react-query";

export function useAddProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      requestId,
      ...body
    }: Omit<AddProjectRequest, "requestId"> & { requestId?: string }) =>
      apiRequest("addProject", { body, requestId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: projectsKey }),
  });
}
