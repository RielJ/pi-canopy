/**
 * The projects server feature (loop factory FR-P1–FR-P10): the project registry, project and global
 * settings, and the folder browser, validated with the shared `apiRoutes` schemas. Listed after
 * `threads`, whose projection maps a root to its project.
 */
import { homedir } from "node:os";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { zValidator } from "@hono/zod-validator";
import {
  type AckResponse,
  type ApiError,
  apiRoutes,
  type BrowseFsResponse,
  type GitInitResponse,
  type GlobalSettingsResponse,
  type ListProjectsResponse,
  type ProjectResponse,
  type ProjectSettingsResponse,
  type StopAllProjectResponse,
} from "@pi-canopy/shared/api/endpoints";
import type { Project, ProjectNeedsYou } from "@pi-canopy/shared/projects/project";
import type { Logger } from "pino";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import type { ThreadsFeature } from "@/features/threads/feature";
import { needsYouByProject } from "@/features/threads/views/views";
import { browseFs, gitInit } from "./fs-browse";
import {
  type IsDriverAwake,
  liveThreads,
  NO_DRIVER_AWAKE,
  type ProjectWork,
  projectThreads,
  stopAll,
} from "./live-work";
import { createProjectService, type ProjectResult, type ProjectService } from "./project-service";
import { createSettingsSnapshot, type SettingsReader } from "./settings-snapshot/settings-snapshot";

function badRequest(error: z.core.$ZodError): Response {
  const issue = error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
  return apiErrorResponse({
    status: 400,
    code: "bad_request",
    message: `${where}${issue?.message ?? "invalid request"}`,
  });
}

const invalid = (result: { success: boolean; error?: z.core.$ZodError }) =>
  result.success || result.error === undefined ? undefined : badRequest(result.error);

export type ProjectsFeature = ServerFeature & {
  /** Available from this feature's `routes` hook on; throws before that. */
  service(): ProjectService;
  /** The FR-P5 `needsYou` count of every project without `removedAt`, in list order. */
  needsYou(): ProjectNeedsYou[];
  /** F28: how many legacy roots the startup migration assigned to a project. */
  legacyRootsAssigned(): Promise<number>;
  /**
   * The project and global settings, read synchronously (F49, F53, FR-Q1, FR-Q2). Every settings
   * or registry write resolves only after this reader shows it.
   */
  readonly settings: SettingsReader;
  /**
   * List it first: its `/api` middleware holds every request until the first settings load (made in
   * this feature's `routes`) completed, so no route serves the defaults of an empty snapshot.
   */
  readonly settingsGate: ServerFeature;
};

export function createProjectsFeature({
  threads,
  work,
  isDriverAwake = NO_DRIVER_AWAKE,
}: {
  threads: Pick<ThreadsFeature, "projection">;
  /**
   * Stop all (FR-P6) stops threads through it. Read per request, so it may name a feature created
   * after this one. Absent: no runs feature, so nothing runs and Stop all stops nothing.
   */
  work?: () => ProjectWork;
  /** FR-P6 "a driver is awake" blocks Remove. Wave 2 (drivers) wires it; default: never awake. */
  isDriverAwake?: IsDriverAwake;
}): ProjectsFeature {
  let service: ProjectService | undefined;
  let legacy: Promise<number> = Promise.resolve(0);
  let logger: Logger | undefined;
  function ready(): ProjectService {
    if (service === undefined) throw new Error("projects service is not ready");
    return service;
  }
  const snapshot = createSettingsSnapshot({ source: ready, log: () => logger });
  /** The first load, started in `routes`. */
  let firstLoad: Promise<void> | undefined;
  return {
    name: "projects",
    service: ready,
    settings: snapshot,
    settingsGate: {
      name: "projects-settings-gate",
      routes({ api }) {
        api.use(async (_c, next) => {
          await firstLoad;
          await next();
        });
      },
    },
    legacyRootsAssigned: () => legacy,
    needsYou() {
      const counts = needsYouByProject(threads.projection());
      return ready()
        .list()
        .map((project) => ({ projectId: project.id, needsYou: counts.get(project.id) ?? 0 }));
    },
    routes({ api, harness, paths, log }) {
      logger = log;
      const projects = createProjectService({
        harness,
        context: BACKGROUND_CONTEXT,
        paths,
        log,
        // F53 write-through. Settings files edited by hand are not seen: a file watcher would
        // call `snapshot.refresh()` too.
        afterChange: () => snapshot.refresh(),
        rootProject: (rootId) => threads.projection().thread(rootId)?.doc.projectId,
        projectThreads: (projectId) => projectThreads(threads.projection(), projectId),
        heads: () =>
          threads
            .projection()
            .threads()
            .filter((thread) => thread.id === thread.doc.rootId),
      });
      service = projects;
      firstLoad = snapshot.refresh();
      // F28: once the projection has scanned, assign roots from before projects to a project.
      legacy = threads
        .projection()
        .ready()
        .then(() => projects.assignLegacyRoots())
        .catch((error: unknown) => {
          log.warn({ err: error }, "could not assign legacy roots");
          return 0;
        });

      const view = (project: Project, counts = needsYouByProject(threads.projection())) =>
        projects.view(project, counts.get(project.id) ?? 0);
      const browseRoots = async () => (await projects.globalSettings()).browseRoots ?? [homedir()];

      async function respond(result: ProjectResult, status: 200 | 201 = 200): Promise<Response> {
        switch (result.kind) {
          case "ok":
            return Response.json(
              { project: await view(result.project) } satisfies ProjectResponse,
              { status },
            );
          case "not_found":
            return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
          case "repo_invalid":
            return apiErrorResponse({ status: 400, code: "repo_invalid", message: result.message });
          case "conflict":
            return apiErrorResponse({ status: 409, code: "conflict", message: result.message });
          case "bad_request":
            return apiErrorResponse({ status: 400, code: "bad_request", message: result.message });
          default: {
            const exhaustive: never = result;
            return exhaustive;
          }
        }
      }

      api.get(apiRoutes.listProjects.path, async (c) => {
        await projects.ready();
        const counts = needsYouByProject(threads.projection());
        const views = await Promise.all(projects.list().map((project) => view(project, counts)));
        return c.json({ projects: views } satisfies ListProjectsResponse);
      });

      api.post(
        apiRoutes.addProject.path,
        zValidator("json", apiRoutes.addProject.body, invalid),
        async (c) => respond(await projects.add(c.req.valid("json")), 201),
      );

      api.patch(
        apiRoutes.updateProject.path,
        zValidator("param", apiRoutes.updateProject.params, invalid),
        zValidator("json", apiRoutes.updateProject.body, invalid),
        async (c) => respond(await projects.update(c.req.valid("param").id, c.req.valid("json"))),
      );

      api.delete(
        apiRoutes.removeProject.path,
        zValidator("param", apiRoutes.removeProject.params, invalid),
        zValidator("json", apiRoutes.removeProject.body, invalid),
        async (c) => {
          const { id } = c.req.valid("param");
          await projects.ready();
          const project = projects.get(id);
          if (project === undefined)
            return respond({ kind: "not_found", message: `No project ${id}` });
          if (project.removedAt === undefined) {
            const projection = threads.projection();
            const live = liveThreads({ projection, projectId: id, isDriverAwake });
            if (live.length > 0) {
              return Response.json(
                {
                  error: {
                    code: "project_busy",
                    message: `${project.name} has live work. Stop it before you remove the project.`,
                    liveThreads: live,
                  },
                } satisfies ApiError,
                { status: 409 },
              );
            }
          }
          const result = await projects.setRemoved(id, true);
          if (result.kind !== "ok") return respond(result);
          return c.json({ ok: true } satisfies AckResponse);
        },
      );

      api.post(
        apiRoutes.stopAllProject.path,
        zValidator("param", apiRoutes.stopAllProject.params, invalid),
        zValidator("json", apiRoutes.stopAllProject.body, invalid),
        async (c) => {
          const { id } = c.req.valid("param");
          await projects.ready();
          const project = projects.get(id);
          if (project === undefined || project.removedAt !== undefined) {
            return respond({ kind: "not_found", message: `No project ${id}` });
          }
          const stopper = work?.();
          const stopped =
            stopper === undefined
              ? { aborted: [], dequeued: [] }
              : await stopAll({
                  projection: threads.projection(),
                  projectId: id,
                  work: stopper,
                  onFailure: (threadId, result) =>
                    log.warn({ threadId, result }, "stop all: could not stop a thread"),
                });
          return c.json({ ok: true, ...stopped } satisfies StopAllProjectResponse);
        },
      );

      api.get(
        apiRoutes.getProjectSettings.path,
        zValidator("param", apiRoutes.getProjectSettings.params, invalid),
        async (c) => {
          const settings = await projects.projectSettings(c.req.valid("param").id);
          if (settings === undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such project" });
          }
          return c.json({ settings } satisfies ProjectSettingsResponse);
        },
      );

      api.put(
        apiRoutes.putProjectSettings.path,
        zValidator("param", apiRoutes.putProjectSettings.params, invalid),
        zValidator("json", apiRoutes.putProjectSettings.body, invalid),
        async (c) => {
          const { id } = c.req.valid("param");
          const result = await projects.putProjectSettings(id, c.req.valid("json").settings);
          if (result.kind !== "ok") return respond(result);
          const settings = await projects.projectSettings(id);
          if (settings === undefined)
            return respond({ kind: "not_found", message: "No such project" });
          return c.json({ settings } satisfies ProjectSettingsResponse);
        },
      );

      api.get(apiRoutes.getGlobalSettings.path, async (c) =>
        c.json({ settings: await projects.globalSettings() } satisfies GlobalSettingsResponse),
      );

      api.put(
        apiRoutes.putGlobalSettings.path,
        zValidator("json", apiRoutes.putGlobalSettings.body, invalid),
        async (c) => {
          const settings = await projects.putGlobalSettings(c.req.valid("json").settings);
          return c.json({ settings } satisfies GlobalSettingsResponse);
        },
      );

      api.get(
        apiRoutes.browseFs.path,
        zValidator("query", apiRoutes.browseFs.query, invalid),
        async (c) => {
          const result = await browseFs({
            roots: await browseRoots(),
            path: c.req.valid("query").path,
          });
          if (result.kind === "invalid") {
            return apiErrorResponse({ status: 403, code: "invalid", message: result.message });
          }
          return c.json(result.value satisfies BrowseFsResponse);
        },
      );

      api.post(
        apiRoutes.gitInit.path,
        zValidator("json", apiRoutes.gitInit.body, invalid),
        async (c) => {
          const result = await gitInit({
            roots: await browseRoots(),
            path: c.req.valid("json").path,
          });
          if (result.kind === "invalid") {
            return apiErrorResponse({ status: 403, code: "invalid", message: result.message });
          }
          return c.json({ entry: result.value } satisfies GitInitResponse);
        },
      );
    },
  };
}
