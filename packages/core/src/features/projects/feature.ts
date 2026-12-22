/**
 * Projects: the project routes, the folder browser and Stop all. The records live in the settings
 * store. List it after the settings and trees features.
 */
import { homedir } from "node:os";
import type { ProjectId } from "@pi-canopy/shared/keys";
import type { Project, ProjectView } from "@pi-canopy/shared/projects/project";
import { contractRoutes } from "@pi-canopy/shared/routes";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { SettingsFeature } from "@/features/settings/feature";
import { createRequestReplays } from "@/features/trees/create/request-replays";
import type { TreesFeature } from "@/features/trees/feature";
import { addProject, repoInvalid } from "./add-project";
import { browseFs, type FsResult, gitInit } from "./fs-browse";
import { liveThreads } from "./live-work";
import { listBranches, readRepoState, resolveBaseBranch } from "./project-repo";

const projectNotFound = (id: ProjectId): ApiRouteError =>
  new ApiRouteError({ status: 404, code: "not_found", message: `No project ${id}` });

function folderResult<T>(result: FsResult<T>): T {
  if (result.kind === "ok") return result.value;
  throw new ApiRouteError({ status: 403, code: "invalid", message: result.message });
}

export function createProjectsFeature({
  settings: settingsFeature,
  trees,
  registry,
  now = Date.now,
}: {
  settings: Pick<SettingsFeature, "settings">;
  trees: Pick<TreesFeature, "parts">;
  registry: HarnessRegistry;
  now?: () => number;
}): ServerFeature {
  return {
    name: "projects",
    routes({ api, store, paths, log }) {
      const settings = settingsFeature.settings();
      const replays = createRequestReplays({ store, now });

      const liveProject = (id: ProjectId): Project => {
        const project = settings.getProject(id);
        if (project === undefined || project.removedAt !== undefined) throw projectNotFound(id);
        return project;
      };

      /** The threads whose status needs the user, counted per project. */
      const needsYouCounts = async (): Promise<ReadonlyMap<ProjectId, number>> => {
        const { records, readModel } = trees.parts();
        const projectOf = new Map(records.listTrees().map((tree) => [tree.id, tree.projectId]));
        const counts = new Map<ProjectId, number>();
        for (const chat of await readModel.listChats({})) {
          const projectId = projectOf.get(chat.rootId);
          if (chat.status.kind !== "needs_you" || projectId == null) continue;
          counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
        }
        return counts;
      };

      const views = async (projects: readonly Project[]): Promise<ProjectView[]> => {
        const counts = await needsYouCounts();
        return Promise.all(
          projects.map(async (project) => ({
            ...project,
            ...(await readRepoState(project.path)),
            needsYou: counts.get(project.id) ?? 0,
          })),
        );
      };

      const respond = async (project: Project): Promise<{ project: ProjectView }> => {
        const [view] = await views([project]);
        if (view === undefined) throw projectNotFound(project.id);
        return { project: view };
      };

      const browseRoots = (): readonly string[] =>
        settings.globalSettings().browseRoots ?? [homedir()];

      registerRoute<typeof contractRoutes.listProjects, ApiEnv>(
        api,
        contractRoutes.listProjects,
        async () => ({ projects: await views(settings.listProjects()) }),
      );
      registerRoute<typeof contractRoutes.addProject, ApiEnv>(
        api,
        contractRoutes.addProject,
        async ({ body }) =>
          respond(await addProject({ settings, replays, dataDir: paths.dataDir, body, now })),
      );
      registerRoute<typeof contractRoutes.updateProject, ApiEnv>(
        api,
        contractRoutes.updateProject,
        async ({ params, body }) => {
          const project = liveProject(params.id);
          if (body.baseBranch !== undefined && body.baseBranch !== project.baseBranch) {
            const branch = await resolveBaseBranch({ path: project.path, wanted: body.baseBranch });
            if (branch.kind === "invalid") throw repoInvalid(branch.message);
            // Removed while git ran.
            liveProject(params.id);
          }
          const updated = settings.updateProject({
            id: params.id,
            patch: {
              name: body.name,
              baseBranch: body.baseBranch,
              lastUsedAt: body.touch === true ? now() : undefined,
            },
          });
          if (updated === undefined) throw projectNotFound(params.id);
          return respond(updated);
        },
      );
      registerRoute<typeof contractRoutes.removeProject, ApiEnv>(
        api,
        contractRoutes.removeProject,
        async ({ params }) => {
          const project = settings.getProject(params.id);
          if (project === undefined) throw projectNotFound(params.id);
          if (project.removedAt !== undefined) return { ok: true };
          const { records } = trees.parts();
          const live = await liveThreads({ records, registry, projectId: params.id });
          if (live.length > 0) {
            throw new ApiRouteError({
              status: 409,
              code: "project_busy",
              message: `${project.name} has live work. Stop it before you remove the project.`,
              liveThreads: live,
            });
          }
          settings.updateProject({ id: params.id, patch: { removedAt: now() } });
          return { ok: true };
        },
      );
      registerRoute<typeof contractRoutes.stopAllProject, ApiEnv>(
        api,
        contractRoutes.stopAllProject,
        async ({ params }) => {
          liveProject(params.id);
          const { records, nodes } = trees.parts();
          const live = await liveThreads({ records, registry, projectId: params.id });
          const running = live.filter((thread) => thread.reason === "running");
          const stopped = await Promise.all(
            running.map(async ({ id }) => {
              try {
                await nodes.sessions.stopRun(id);
                return id;
              } catch (error) {
                log.warn({ err: error, threadId: id }, "stop all: could not stop a thread");
                return undefined;
              }
            }),
          );
          return { ok: true, aborted: stopped.filter((id) => id !== undefined), dequeued: [] };
        },
      );
      registerRoute<typeof contractRoutes.listBranches, ApiEnv>(
        api,
        contractRoutes.listBranches,
        ({ params }) => listBranches(liveProject(params.id).path),
      );
      registerRoute<typeof contractRoutes.browseFs, ApiEnv>(
        api,
        contractRoutes.browseFs,
        async ({ query }) =>
          folderResult(await browseFs({ roots: browseRoots(), path: query.path })),
      );
      registerRoute<typeof contractRoutes.gitInit, ApiEnv>(
        api,
        contractRoutes.gitInit,
        async ({ body }) => ({
          entry: folderResult(await gitInit({ roots: browseRoots(), path: body.path })),
        }),
      );
      // Archived trees come with the import of the old server's data (#103).
      registerRoute<typeof contractRoutes.listArchivedRoots, ApiEnv>(
        api,
        contractRoutes.listArchivedRoots,
        () => ({ roots: [] }),
      );
    },
  };
}
