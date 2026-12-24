import { projectsKey } from "@/features/settings/queries";
import { contractRequest } from "@/lib/api/client";
import type { AddProjectRequest } from "@pi-canopy/shared/projects/project-requests";
import { useMutation, useQueryClient } from "@tanstack/react-query";

export function useLocateProject(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (path: string) =>
      contractRequest("locateProject", { params: { id: projectId }, body: { path } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: projectsKey }),
  });
}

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
