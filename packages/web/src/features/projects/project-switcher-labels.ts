import type { ProjectView } from "@pi-canopy/shared/contract/projects/project";

type RepoFields = Pick<ProjectView, "branch" | "shortSha" | "pathMissing">;

/**
 * A project's repo state alone, `<branch> · <sha>`, for a switcher row whose title is already the
 * name. A missing path says so; a detached HEAD shows only the sha.
 */
export function repoState(project: RepoFields): string {
  if (project.pathMissing) return "path missing";
  return [project.branch, project.shortSha].filter((part) => part !== null).join(" · ");
}

/**
 * A project's repo state as the menu's Switch project row shows it (FR-U1):
 * `<name> · <branch> · <sha>`.
 */
export function projectSubtitle(project: Pick<ProjectView, "name"> & RepoFields): string {
  return [project.name, repoState(project)].filter((part) => part !== "").join(" · ");
}
