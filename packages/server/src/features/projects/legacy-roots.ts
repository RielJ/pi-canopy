/**
 * F28: roots created before projects (loop factory FR-P3) have no `projectId`. Each one goes to the
 * live project whose path contains the root's repo path; the longest such path wins.
 */
import type { Project } from "@pi-canopy/shared/projects/project";
import { isInside } from "./fs-browse";

/** A head without `projectId`; `repoPath` is already through realpath, as project paths are. */
export type LegacyRoot = { readonly id: string; readonly repoPath: string };

/** Root id → project id for every root some project contains. Roots no project contains are left out. */
export function legacyRootAssignments({
  roots,
  projects,
}: {
  roots: readonly LegacyRoot[];
  projects: readonly Pick<Project, "id" | "path">[];
}): Map<string, string> {
  const assigned = new Map<string, string>();
  for (const root of roots) {
    let best: Pick<Project, "id" | "path"> | undefined;
    for (const project of projects) {
      if (!isInside(root.repoPath, project.path)) continue;
      if (best === undefined || project.path.length > best.path.length) best = project;
    }
    if (best !== undefined) assigned.set(root.id, best.id);
  }
  return assigned;
}
