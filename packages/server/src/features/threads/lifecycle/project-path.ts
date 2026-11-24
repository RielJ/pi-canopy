/**
 * Loop factory §8: while a project's folder is missing, its roots are read-only. A send to any of
 * their threads is refused with a message that names the folder, until the folder is back (checked
 * on every send) or the project is removed.
 */
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type { Project } from "@pi-canopy/shared/projects/project";
import type { Hono } from "hono";
import { apiErrorResponse } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import type { ThreadProjection } from "../views/projection";
import { projectIdOf } from "../views/views";

/** The projects service as the send guard reads it (`ProjectService`). */
export type ProjectPaths = {
  get(id: string): Project | undefined;
  /** Whether the project's folder is gone. Checked on each call. */
  pathMissing(id: string): Promise<boolean>;
};

/** Why a send to `threadId` is refused, or undefined when its project's folder is there. */
export async function missingPathRefusal({
  projection,
  projects,
  threadId,
}: {
  projection: ThreadProjection;
  projects: ProjectPaths;
  threadId: string;
}): Promise<string | undefined> {
  const thread = projection.thread(threadId);
  if (thread === undefined) return undefined;
  const projectId = projectIdOf(projection, thread);
  const project = projectId === undefined ? undefined : projects.get(projectId);
  if (project === undefined || !(await projects.pathMissing(project.id))) return undefined;
  return (
    `Project ${project.name}'s folder ${project.path} is missing, so its threads are read-only. ` +
    "Put the folder back, or remove the project."
  );
}

/** The thread routes that start model work; the runs feature serves them. */
const SEND_PATHS = [apiRoutes.sendMessage.path, apiRoutes.startThread.path];

/**
 * Refuses `POST` sends and starts with 409 `conflict` while the thread's project folder is missing.
 * Register it before the runs feature adds those routes, so it runs first.
 */
export function refuseSendsWhilePathMissing({
  api,
  projection,
  projects,
}: {
  api: Hono<ApiEnv>;
  projection: ThreadProjection;
  projects: () => ProjectPaths | undefined;
}): void {
  for (const path of SEND_PATHS) {
    api.on("POST", path, async (c, next) => {
      const registry = projects();
      const threadId = c.req.param("id");
      if (registry !== undefined && threadId !== undefined) {
        await projection.ready();
        const message = await missingPathRefusal({ projection, projects: registry, threadId });
        if (message !== undefined)
          return apiErrorResponse({ status: 409, code: "conflict", message });
      }
      await next();
      return undefined;
    });
  }
}
