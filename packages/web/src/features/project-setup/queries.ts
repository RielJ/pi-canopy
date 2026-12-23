import { projectSettingsKey, projectsKey } from "@/features/settings/queries";
import { contractRequest } from "@/lib/api/client";
import type {
  ProjectSetupView,
  PutProjectSetupRequest,
} from "@pi-canopy/shared/project-setup/project-setup";
import type { ProjectSettingsResponse } from "@pi-canopy/shared/settings/settings-routes";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export const projectSetupKey = (projectId: string) => [...projectsKey, projectId, "setup"] as const;

export function useProjectSetup(projectId: string) {
  return useQuery({
    queryKey: projectSetupKey(projectId),
    queryFn: ({ signal }) =>
      contractRequest("getProjectSetup", { params: { id: projectId }, signal }),
  });
}

export type SetupChange = Omit<PutProjectSetupRequest, "requestId">;

export function usePutProjectSetup(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SetupChange) =>
      contractRequest("putProjectSetup", { params: { id: projectId }, body }),
    onSuccess: (view: ProjectSetupView) => {
      queryClient.setQueryData(projectSetupKey(projectId), view);
      // Setup writes the project's settings (PS-6). A skill switch sends the whole cached copy
      // back, so an old copy would undo this save.
      queryClient.setQueryData<ProjectSettingsResponse>(projectSettingsKey(projectId), (old) =>
        old === undefined
          ? undefined
          : {
              settings: {
                ...old.settings,
                harness: view.defaultHarness ?? old.settings.harness,
                checkCommands: view.checks,
                worktreeSetup: view.worktree,
              },
            },
      );
    },
  });
}
