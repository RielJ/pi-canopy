import { apiRequest } from "@/lib/api/client";
import { useQuery } from "@tanstack/react-query";

/** `useCreateRoot` invalidates this key, so a new root shows in the select at once. */
export const rootsQueryKey = ["roots"] as const;

/**
 * `GET /roots` for the root select. The graph store cannot feed it: on `/r/:rootId` it holds only
 * that root's threads, and the select must list every root and its thread count.
 */
export function useRoots({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    enabled,
    queryKey: rootsQueryKey,
    queryFn: ({ signal }) => apiRequest("listRoots", { signal }),
    select: (data) => data.roots,
  });
}
