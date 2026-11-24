import { apiRequest } from "@/lib/api/client";
import type {
  GlobalSettingsResponse,
  ProjectSettingsResponse,
} from "@pi-canopy/shared/api/endpoints";
import type { GlobalSettings, ProjectSettings } from "@pi-canopy/shared/projects/settings";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

/** Every project query lives under this key, so one invalidation refreshes the switcher too. */
export const projectsKey = ["projects"] as const;
export const projectSettingsKey = (projectId: string) =>
  [...projectsKey, projectId, "settings"] as const;
export const globalSettingsKey = ["settings", "global"] as const;

export function useProjects() {
  return useQuery({
    queryKey: projectsKey,
    queryFn: ({ signal }) => apiRequest("listProjects", { signal }),
  });
}

export function useProjectSettings(projectId: string) {
  return useQuery({
    queryKey: projectSettingsKey(projectId),
    queryFn: ({ signal }) =>
      apiRequest("getProjectSettings", { params: { id: projectId }, signal }),
  });
}

export function useGlobalSettings() {
  return useQuery({
    queryKey: globalSettingsKey,
    queryFn: ({ signal }) => apiRequest("getGlobalSettings", { signal }),
  });
}

export function usePutProjectSettings(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (settings: ProjectSettings) =>
      apiRequest("putProjectSettings", { params: { id: projectId }, body: { settings } }),
    onSuccess: async (response: ProjectSettingsResponse) => {
      queryClient.setQueryData(projectSettingsKey(projectId), response);
      // Name and base branch also live on the project record the switcher lists.
      await queryClient.invalidateQueries({ queryKey: projectsKey, exact: true });
    },
  });
}

export function usePutGlobalSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (settings: GlobalSettings) =>
      apiRequest("putGlobalSettings", { body: { settings } }),
    onSuccess: (response: GlobalSettingsResponse) => {
      queryClient.setQueryData(globalSettingsKey, response);
      // The browse roots and the build cap change what other screens show.
      return queryClient.invalidateQueries({ queryKey: ["fs"] });
    },
  });
}

export function useRemoveProject(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest("removeProject", { params: { id: projectId }, body: {} }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: projectsKey }),
  });
}

export function useStopAllProject(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest("stopAllProject", { params: { id: projectId }, body: {} }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: projectsKey }),
        queryClient.invalidateQueries({ queryKey: ["threads"] }),
      ]),
  });
}
