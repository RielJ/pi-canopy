import type { ProjectView } from "@pi-canopy/shared/contract/projects/project";
import { useParams } from "@tanstack/react-router";
import { useProject } from "./queries";

/** localStorage key for the project `/` opens on this device (FR-P4). */
export const LAST_PROJECT_KEY = "pi-canopy.lastProjectId";

export function readLastProjectId(): string | undefined {
  try {
    return localStorage.getItem(LAST_PROJECT_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

export function writeLastProjectId(projectId: string): void {
  try {
    localStorage.setItem(LAST_PROJECT_KEY, projectId);
  } catch {
    // Private mode or a full quota: `/` falls back to the most recently used project.
  }
}

/**
 * The project `/` opens: the last one used on this device if it still exists, otherwise the one
 * used most recently anywhere. Undefined when no project exists. `projects` is sorted newest first.
 */
export function pickStartProject(
  projects: readonly ProjectView[],
  lastId: string | undefined,
): ProjectView | undefined {
  return projects.find((project) => project.id === lastId) ?? projects[0];
}

/** The `$projectId` of the current `/p/$projectId/…` route, or undefined outside one. */
export function useActiveProjectId(): string | undefined {
  return useParams({ strict: false }).projectId;
}

/**
 * The active project: its id from the URL and its record once the project list loads. Use only
 * under `/p/$projectId`.
 */
export function useActiveProject(): { projectId: string; project: ProjectView | undefined } {
  const projectId = useActiveProjectId();
  if (projectId === undefined) throw new Error("useActiveProject needs a /p/$projectId route");
  return { projectId, project: useProject(projectId) };
}
