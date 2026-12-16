import { contractRequest } from "@/lib/api/client";
import { useQuery } from "@tanstack/react-query";

/**
 * `GET /projects/:id/branches`: the repo's local branches and the checked-out one (null on a
 * detached HEAD). The New chat branch picker lists them.
 */
export function useBranches(projectId: string) {
  return useQuery({
    queryKey: ["branches", projectId],
    queryFn: ({ signal }) => contractRequest("listBranches", { params: { id: projectId }, signal }),
    staleTime: 30_000,
  });
}
