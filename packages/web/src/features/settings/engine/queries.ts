import { apiRequest } from "@/lib/api/client";
import type { DenyEntry, EngineStatus, HostClass } from "@pi-canopy/shared/engine/engine-status";
import type { NewTreeEngine } from "@pi-canopy/shared/engine/tree-engine";
import type { ProjectEngineResponse } from "@pi-canopy/shared/api/endpoints";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export const engineStatusKey = ["engine-status"] as const;

/** Host memory moves; refresh while Settings is open. */
const REFRESH_MS = 10_000;

export function useEngineStatus() {
  return useQuery({
    queryKey: engineStatusKey,
    queryFn: ({ signal }) => apiRequest("engineStatus", { signal }),
    refetchInterval: REFRESH_MS,
  });
}

export const projectEngineKey = (projectId: string) => ["project-engine", projectId] as const;

/** The engine the project's next trees run on. */
export function useProjectEngine(projectId: string) {
  return useQuery({
    queryKey: projectEngineKey(projectId),
    queryFn: ({ signal }) => apiRequest("getProjectEngine", { params: { id: projectId }, signal }),
  });
}

/** Changes it; trees that exist keep theirs. */
export function usePutProjectEngine(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (engine: NewTreeEngine) =>
      apiRequest("putProjectEngine", { params: { id: projectId }, body: { engine } }),
    onSuccess: (response: ProjectEngineResponse) =>
      queryClient.setQueryData(projectEngineKey(projectId), response),
  });
}

/** Saves one class's list; the answer is the new status, so the page shows it at once. */
export function useSetDenyList() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ hostClass, entries }: { hostClass: HostClass; entries: DenyEntry[] }) =>
      apiRequest("setDenyList", { body: { hostClass, entries } }),
    onSuccess: (status: EngineStatus) => queryClient.setQueryData(engineStatusKey, status),
  });
}
