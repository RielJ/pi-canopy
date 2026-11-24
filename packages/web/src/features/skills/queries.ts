import { apiRequest } from "@/lib/api/client";
import { useQuery } from "@tanstack/react-query";

export function projectSkillsQueryKey(projectId: string) {
  return ["projectSkills", { projectId }] as const;
}

/** FR-S1, FR-S6: the project's detected skills with their switch state. Settings and the `/` picker read it. */
export function useProjectSkills(
  projectId: string,
  { enabled = true }: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: projectSkillsQueryKey(projectId),
    queryFn: ({ signal }) => apiRequest("listSkills", { params: { id: projectId }, signal }),
    enabled,
  });
}
