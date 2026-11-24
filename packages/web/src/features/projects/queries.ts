import { apiRequest } from "@/lib/api/client";
import type { ListProjectsResponse } from "@pi-canopy/shared/api/endpoints";
import type { ProjectNeedsYou, ProjectView } from "@pi-canopy/shared/projects/project";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

export const projectsQueryKey = ["projects"] as const;

/** FR-U4: the switcher lists projects by last use, newest first; removed ones are hidden. */
export function sortProjects(projects: readonly ProjectView[]): ProjectView[] {
  return projects
    .filter((project) => project.removedAt === undefined)
    .toSorted((a, b) => b.lastUsedAt - a.lastUsedAt);
}

/** Every registered project, sorted for the switcher. */
export function useProjects() {
  return useQuery({
    queryKey: projectsQueryKey,
    queryFn: ({ signal }) => apiRequest("listProjects", { signal }),
    select: (data) => sortProjects(data.projects),
  });
}

/**
 * A `projects.needsYou` frame (FR-P5) written into the cached project list, so the switcher's
 * counts move without a refetch. The frame lists every project; one not listed has 0.
 */
export function applyProjectsNeedsYou(
  queryClient: QueryClient,
  counts: readonly ProjectNeedsYou[],
): void {
  const byId = new Map(counts.map((count) => [count.projectId, count.needsYou]));
  queryClient.setQueryData<ListProjectsResponse>(projectsQueryKey, (data) =>
    data === undefined
      ? undefined
      : {
          ...data,
          projects: data.projects.map((project) => {
            const needsYou = byId.get(project.id) ?? 0;
            return needsYou === project.needsYou ? project : { ...project, needsYou };
          }),
        },
  );
}

/** One project by id, from the shared project list. */
export function useProject(projectId: string): ProjectView | undefined {
  const { data } = useProjects();
  return data?.find((project) => project.id === projectId);
}

/** Bumps `lastUsedAt` when the client switches to a project (FR-U4). Best effort. */
export function useTouchProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (projectId: string) =>
      apiRequest("updateProject", {
        params: { id: projectId },
        body: { touch: true },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: projectsQueryKey }),
  });
}

export const statusQueryKey = (projectId: string) => ["status", { projectId }] as const;

/** The ⋯ menu status card (FR-U1, FR-Q3). Polled while the menu is open. */
export function useStatus(projectId: string, { enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: statusQueryKey(projectId),
    queryFn: ({ signal }) => apiRequest("getStatus", { query: { projectId }, signal }),
    enabled,
    refetchInterval: enabled ? 5_000 : false,
  });
}

/** The project's settings, for the menu's Model row. */
export function useProjectSettings(projectId: string, { enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: ["projectSettings", { projectId }] as const,
    queryFn: ({ signal }) =>
      apiRequest("getProjectSettings", { params: { id: projectId }, signal }),
    enabled,
  });
}
