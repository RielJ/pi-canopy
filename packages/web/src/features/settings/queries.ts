import { contractRequest } from "@/lib/api/client";
import type {
  GlobalSettingsResponse,
  ProjectChecksResponse,
  ProjectSettingsResponse,
} from "@pi-canopy/shared/settings/settings-routes";
import type {
  GlobalSettingsView,
  ProjectChecksView,
  ProjectSettingsView,
} from "@pi-canopy/shared/settings/project-settings";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { projectSkillsQueryKey } from "@/features/skills/queries";
import { withChange, type SwitchChange } from "./switches/switches";

/** Every project query lives under this key, so one invalidation refreshes the switcher too. */
export const projectsKey = ["projects"] as const;
export const projectSettingsKey = (projectId: string) =>
  [...projectsKey, projectId, "settings"] as const;
/** First-time setup, which shows some of the same settings (`features/project-setup`, PS-6). */
export const projectSetupKey = (projectId: string) => [...projectsKey, projectId, "setup"] as const;
export const globalSettingsKey = ["settings", "global"] as const;
export const projectCheckConfigKey = (projectId: string) =>
  [...projectsKey, projectId, "check-config"] as const;
export const projectExtensionsKey = (projectId: string) =>
  [...projectsKey, projectId, "extensions"] as const;

/** FR-E1–E3: the project's detected extensions with their switch and support level. */
export function useProjectExtensions(projectId: string) {
  return useQuery({
    queryKey: projectExtensionsKey(projectId),
    queryFn: ({ signal }) =>
      contractRequest("listExtensions", { params: { id: projectId }, signal }),
  });
}

export const projectFitKey = (projectId: string) => [...projectsKey, projectId, "fit"] as const;

/** EX-3: which extensions and skills do not clearly fit canopy. The lists show without it. */
export function useProjectFit(projectId: string, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: projectFitKey(projectId),
    queryFn: ({ signal }) =>
      contractRequest("getProjectFit", { params: { id: projectId }, signal }),
    enabled,
  });
}

export type { SwitchChange } from "./switches/switches";

/** Refetches the lists whose `enabled` field the switches decide, for one project or all. */
function invalidateSwitchLists(queryClient: QueryClient, projectId?: string) {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: projectId === undefined ? ["projectSkills"] : projectSkillsQueryKey(projectId),
    }),
    projectId === undefined
      ? queryClient.invalidateQueries({
          predicate: (query) =>
            query.queryKey[0] === "projects" && query.queryKey[2] === "extensions",
        })
      : queryClient.invalidateQueries({ queryKey: projectExtensionsKey(projectId) }),
  ]);
}

/**
 * Flips one skill or extension switch in the project settings file (FR-S2, FR-E2). The switch
 * shows the new value at once; writes run one after another, each carrying every earlier flip, and
 * the settings refetch after the last one.
 */
export function useSetProjectSwitch(projectId: string) {
  const queryClient = useQueryClient();
  const key = projectSettingsKey(projectId);
  const mutation = useMutation({
    mutationKey: [...key, "switch"],
    scope: { id: `project-switch:${projectId}` },
    mutationFn: (settings: ProjectSettingsView) =>
      contractRequest("putProjectSettings", { params: { id: projectId }, body: { settings } }),
    onSettled: async () => {
      if (queryClient.isMutating({ mutationKey: [...key, "switch"] }) > 1) return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key, exact: true }),
        invalidateSwitchLists(queryClient, projectId),
      ]);
    },
  });
  const set = (...changes: readonly SwitchChange[]) => {
    const current = queryClient.getQueryData<ProjectSettingsResponse>(key);
    if (current === undefined) return;
    const settings = changes.reduce(withChange, current.settings);
    queryClient.setQueryData<ProjectSettingsResponse>(key, { settings });
    mutation.mutate(settings);
  };
  return { set, error: mutation.error };
}

/** {@link useSetProjectSwitch} for the global settings file; every project's lists refetch. */
export function useSetGlobalSwitch() {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: [...globalSettingsKey, "switch"],
    scope: { id: "global-switch" },
    mutationFn: (settings: GlobalSettingsView) =>
      contractRequest("putGlobalSettings", { body: { settings } }),
    onSettled: async () => {
      if (queryClient.isMutating({ mutationKey: [...globalSettingsKey, "switch"] }) > 1) return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: globalSettingsKey, exact: true }),
        invalidateSwitchLists(queryClient),
      ]);
    },
  });
  const set = (change: SwitchChange) => {
    const current = queryClient.getQueryData<GlobalSettingsResponse>(globalSettingsKey);
    if (current === undefined) return;
    const settings = withChange(current.settings, change);
    queryClient.setQueryData<GlobalSettingsResponse>(globalSettingsKey, { settings });
    mutation.mutate(settings);
  };
  return { set, error: mutation.error };
}

export function useProjects() {
  return useQuery({
    queryKey: projectsKey,
    queryFn: ({ signal }) => contractRequest("listProjects", { signal }),
  });
}

export function useProjectSettings(projectId: string) {
  return useQuery({
    queryKey: projectSettingsKey(projectId),
    queryFn: ({ signal }) =>
      contractRequest("getProjectSettings", { params: { id: projectId }, signal }),
  });
}

export function useProjectCheckConfig(projectId: string) {
  return useQuery({
    queryKey: projectCheckConfigKey(projectId),
    queryFn: ({ signal }) =>
      contractRequest("getProjectChecks", { params: { id: projectId }, signal }),
  });
}

export function useGlobalSettings() {
  return useQuery({
    queryKey: globalSettingsKey,
    queryFn: ({ signal }) => contractRequest("getGlobalSettings", { signal }),
  });
}

/** GET /harnesses: every harness of this server, also one that did not load. */
export function useHarnesses() {
  return useQuery({
    queryKey: ["harnesses"],
    queryFn: ({ signal }) => contractRequest("listHarnesses", { signal }),
  });
}

export function usePutProjectSettings(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (settings: ProjectSettingsView) =>
      contractRequest("putProjectSettings", { params: { id: projectId }, body: { settings } }),
    onSuccess: async (response: ProjectSettingsResponse) => {
      queryClient.setQueryData(projectSettingsKey(projectId), response);
      await Promise.all([
        // Name and base branch also live on the project record the switcher lists.
        queryClient.invalidateQueries({ queryKey: projectsKey, exact: true }),
        queryClient.invalidateQueries({ queryKey: projectSetupKey(projectId) }),
      ]);
    },
  });
}

export function usePutProjectCheckConfig(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (config: ProjectChecksView) =>
      contractRequest("putProjectChecks", { params: { id: projectId }, body: { config } }),
    onSuccess: (response: ProjectChecksResponse) => {
      queryClient.setQueryData(projectCheckConfigKey(projectId), response);
    },
  });
}

export function usePutGlobalSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (settings: GlobalSettingsView) =>
      contractRequest("putGlobalSettings", { body: { settings } }),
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
    mutationFn: () => contractRequest("removeProject", { params: { id: projectId }, body: {} }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: projectsKey }),
  });
}

export function useStopAllProject(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => contractRequest("stopAllProject", { params: { id: projectId }, body: {} }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: projectsKey }),
        queryClient.invalidateQueries({ queryKey: ["threads"] }),
      ]),
  });
}
