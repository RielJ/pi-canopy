/**
 * The project a new tree belongs to, and what it starts with. A request that names a project must
 * name its folder too; one that names none gets the project of its folder.
 */
import { realpath } from "node:fs/promises";
import type { Project } from "@pi-canopy/shared/projects/project";
import { effectiveDefaultModel } from "@pi-canopy/shared/settings/project-settings";
import { ApiRouteError } from "@/app/errors";
import type { SettingsStore } from "@/features/settings/settings-store";
import type { ResolveTreeProject } from "@/features/trees/create/create-tree";

const isLive = (project: Project | undefined): project is Project =>
  project !== undefined && project.removedAt === undefined;

export function createTreeProjectResolver({
  settings: settingsOf,
}: {
  /** Asked per request: the store opens after the features are built. */
  settings: () => Pick<
    SettingsStore,
    "getProject" | "globalSettings" | "projectAt" | "projectSettings"
  >;
}): ResolveTreeProject {
  return async ({ projectId, repoPath }) => {
    const settings = settingsOf();
    // Projects are saved under their realpath. A folder that is gone keeps its name for the error.
    const path = await realpath(repoPath).catch(() => repoPath);
    const project =
      projectId === undefined ? settings.projectAt(path) : settings.getProject(projectId);
    if (!isLive(project)) {
      throw projectId === undefined
        ? new ApiRouteError({
            status: 400,
            code: "repo_invalid",
            message: `${repoPath} is not a project. Add it first.`,
          })
        : new ApiRouteError({
            status: 404,
            code: "not_found",
            message: `No project ${projectId}`,
          });
    }
    if (project.path !== path) {
      throw new ApiRouteError({
        status: 400,
        code: "repo_invalid",
        message: `repoPath: ${repoPath} is not the folder of project ${project.name}.`,
      });
    }
    const own = settings.projectSettings(project.id);
    const global = settings.globalSettings();
    const model = effectiveDefaultModel({ global, project: own ?? {} });
    return {
      projectId: project.id,
      repoPath: project.path,
      harness: own?.harness ?? global.harness,
      mode: own?.defaultMode ?? global.defaultMode,
      ...(model === null ? {} : { model }),
    };
  };
}
