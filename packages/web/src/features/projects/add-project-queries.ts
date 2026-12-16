import { projectsKey } from "@/features/settings/queries";
import { contractRequest } from "@/lib/api/client";
import type { AddProjectRequest } from "@pi-canopy/shared/contract/projects/project-requests";
import { useMutation, useQueryClient } from "@tanstack/react-query";

export function useAddProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      requestId,
      ...body
    }: Omit<AddProjectRequest, "requestId"> & { requestId?: string }) =>
      contractRequest("addProject", { body, requestId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: projectsKey }),
  });
}
