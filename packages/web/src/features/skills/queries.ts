import { contractRequest } from "@/lib/api/client";
import type { SkillView } from "@pi-canopy/shared/contract/installs/skills-extensions";
import { useQuery } from "@tanstack/react-query";

export function projectSkillsQueryKey(projectId: string) {
  return ["projectSkills", { projectId }] as const;
}

/** One skill's whole SKILL.md, read only while `enabled` (the Settings preview is open). */
export function useSkillFile({
  projectId,
  skill,
}: {
  projectId: string;
  skill: Pick<SkillView, "scope" | "name"> | undefined;
}) {
  return useQuery({
    queryKey: ["skillFile", { projectId, scope: skill?.scope, name: skill?.name }] as const,
    queryFn: ({ signal }) => {
      if (skill === undefined) throw new Error("no skill to read");
      return contractRequest("readSkillFile", {
        params: { id: projectId, scope: skill.scope, name: skill.name },
        signal,
      });
    },
    enabled: skill !== undefined,
  });
}

/** FR-S1, FR-S6: the project's detected skills with their switch state. Settings and the `/` picker read it. */
export function useProjectSkills(
  projectId: string,
  { enabled = true }: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: projectSkillsQueryKey(projectId),
    queryFn: ({ signal }) => contractRequest("listSkills", { params: { id: projectId }, signal }),
    enabled,
  });
}
