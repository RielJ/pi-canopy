import { apiRequest } from "@/lib/api/client";
import type { DenyEntry, EngineStatus, HostClass } from "@pi-canopy/shared/engine/engine-status";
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

/** Saves one class's list; the answer is the new status, so the page shows it at once. */
export function useSetDenyList() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ hostClass, entries }: { hostClass: HostClass; entries: DenyEntry[] }) =>
      apiRequest("setDenyList", { body: { hostClass, entries } }),
    onSuccess: (status: EngineStatus) => queryClient.setQueryData(engineStatusKey, status),
  });
}
