import type { ProjectView } from "@pi-canopy/shared/projects/project";

/**
 * A project's repo state as the switcher and the menu's Switch project row show it (FR-U1):
 * `<name> · <branch> · <sha>`. A missing path says so instead; a detached HEAD shows only the sha.
 */
export function projectSubtitle(
  project: Pick<ProjectView, "name" | "branch" | "shortSha" | "pathMissing">,
): string {
  if (project.pathMissing) return `${project.name} · path missing`;
  return [project.name, project.branch, project.shortSha]
    .filter((part) => part !== null)
    .join(" · ");
}
