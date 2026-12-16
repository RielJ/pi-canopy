import { useActiveProjectId } from "@/features/projects/active-project";
import { contractRequest } from "@/lib/api/client";
import { useQuery } from "@tanstack/react-query";

/**
 * One project's roots (FR-P4); `null` is every project. `useCreateRoot` invalidates `["roots"]`,
 * so a new root shows in the select at once.
 */
export const rootsQueryKey = (projectId: string | undefined) =>
  ["roots", { projectId: projectId ?? null }] as const;

/**
 * `GET /roots?projectId=` for the root select: the active project's roots (every project's outside
 * `/p/$projectId`). The graph store cannot feed it: on `/r/:rootId` it holds only that root's
 * threads, and the select must list every root and its thread count.
 */
export function useRoots({ enabled = true }: { enabled?: boolean } = {}) {
  const projectId = useActiveProjectId();
  return useQuery({
    enabled,
    queryKey: rootsQueryKey(projectId),
    queryFn: ({ signal }) =>
      contractRequest("listTrees", {
        query: projectId === undefined ? {} : { projectId },
        signal,
      }),
    select: (data) => data.trees,
  });
}
