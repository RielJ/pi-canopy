/**
 * The read routes and root creation: `GET /roots`, `POST /roots` (FR-1, FR-P3), `GET /threads`, and
 * `GET /tracker`, served from the thread projection.
 */
import { zValidator } from "@hono/zod-validator";
import {
  apiRoutes,
  type CreateRootRequest,
  type CreateRootResponse,
  type ListRootsResponse,
  type ListThreadsResponse,
  type TrackerResponse,
} from "@pi-canopy/shared/api/endpoints";
import type { Hono } from "hono";
import type { z } from "zod";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { checkRootProject, type RootProjects, type RootService } from "../roots";
import type { RunSettingsDefaults } from "../run-settings";
import type { ThreadProjection } from "./projection";
import { listTracker } from "./tracker";
import { listRoots, listThreads, rootSummary } from "./views";

type ViewRoutesInput = {
  readonly api: Hono<ApiEnv>;
  readonly projection: ThreadProjection;
  readonly roots: RootService;
  /** The project registry `POST /roots` checks, read on each request. Undefined: no check. */
  readonly projects: () => RootProjects | undefined;
  /** The run settings under each root's own, for the `GET /threads` rows. */
  readonly defaults: RunSettingsDefaults;
};

/** FR-1: a bad `repoPath` is `repo_invalid`, not a generic `bad_request`. */
function createRootInvalid(error: z.core.$ZodError): Response {
  const repoIssue = error.issues.find((issue) => issue.path[0] === "repoPath");
  if (repoIssue === undefined) return badRequest(error);
  return apiErrorResponse({ status: 400, code: "repo_invalid", message: repoIssue.message });
}

/**
 * FR-P3: the request with its checked `projectId`, or the refusal. Without a registry the request
 * passes unchanged.
 */
async function withRootProject(
  projects: RootProjects | undefined,
  input: CreateRootRequest,
): Promise<CreateRootRequest | Response> {
  if (projects === undefined) return input;
  const owner = await checkRootProject(projects, input);
  switch (owner.kind) {
    case "ok":
      return { ...input, projectId: owner.projectId };
    case "project_not_found":
      return apiErrorResponse({ status: 404, code: "not_found", message: owner.message });
    case "outside_project":
      return apiErrorResponse({ status: 400, code: "bad_request", message: owner.message });
    default: {
      const exhaustive: never = owner;
      return exhaustive;
    }
  }
}

export function registerViewRoutes(input: ViewRoutesInput): void {
  const { api, projection, roots, projects, defaults } = input;

  api.get(
    apiRoutes.listRoots.path,
    zValidator("query", apiRoutes.listRoots.query, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      await projection.ready();
      return c.json({
        roots: listRoots(projection, c.req.valid("query")),
      } satisfies ListRootsResponse);
    },
  );

  api.post(
    apiRoutes.createRoot.path,
    zValidator("json", apiRoutes.createRoot.body, (result) =>
      result.success ? undefined : createRootInvalid(result.error),
    ),
    async (c) => {
      await projection.ready();
      const request = await withRootProject(projects(), c.req.valid("json"));
      if (request instanceof Response) return request;
      const result = await roots.createRoot(request);
      if (result.kind === "repo_invalid") {
        return apiErrorResponse({ status: 400, code: "repo_invalid", message: result.message });
      }
      if (result.kind === "task_refused") {
        const status = result.code === "not_found" ? 404 : 409;
        return apiErrorResponse({ status, code: result.code, message: result.message });
      }
      const root = rootSummary(projection, result.rootId);
      if (root === undefined) throw new Error(`root ${result.rootId} is not in the projection`);
      return c.json({ root } satisfies CreateRootResponse, result.kind === "created" ? 201 : 200);
    },
  );

  api.get(
    apiRoutes.listThreads.path,
    zValidator("query", apiRoutes.listThreads.query, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      await projection.ready();
      const query = c.req.valid("query");
      return c.json({
        threads: listThreads(projection, query, defaults),
      } satisfies ListThreadsResponse);
    },
  );

  api.get(
    apiRoutes.tracker.path,
    zValidator("query", apiRoutes.tracker.query, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      await projection.ready();
      return c.json({
        rows: listTracker(projection, c.req.valid("query")),
      } satisfies TrackerResponse);
    },
  );
}
