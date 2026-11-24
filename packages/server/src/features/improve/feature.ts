/**
 * The Improve feature. Loop factory (FR-I1, FR-I2): `POST /projects/:id/improve` starts a Discuss
 * driver in the project's Improve root and never reads `improve.repoPath`.
 *
 * Deprecated W13 routes, kept until the web moves to the project route: `GET /improve`,
 * `PUT /improve/config` and `POST /improve`. Their repo path resolves per request
 * (`improve-config.ts`), so a saved path takes effect at once, with no restart (W13.6).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { zValidator } from "@hono/zod-validator";
import {
  apiRoutes,
  type CreatedThreadResponse,
  type ImproveStateResponse,
} from "@pi-canopy/shared/api/endpoints";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import type { RunsFeature } from "@/features/runs/feature";
import type { ProjectService } from "@/features/projects/project-service";
import type { ThreadsFeature } from "@/features/threads/feature";
import { resolveRepo } from "@/features/threads/repo";
import { resolveImproveRepoPath, saveImproveRepoPath } from "./improve-config";
import { createImproveStarter, improveRootId, type StartResult } from "./start";

export type ImproveFeatureOptions = {
  readonly threads: Pick<ThreadsFeature, "projection" | "branches">;
  /** Listed before this feature: Start sends the first message through it. */
  readonly runs: Pick<RunsFeature, "send">;
  /** Where the git fallback looks (W13.1). Default: this file's directory. */
  readonly sourceDir?: string;
  /**
   * The project registry, read per request (FR-I1). Absent: every `POST /projects/:id/improve`
   * is 404.
   */
  readonly projects?: () => ProjectService;
};

/** The Start response: `CreatedThreadResponse` plus the Improve root's id. */
type StartImproveResponse = CreatedThreadResponse & { readonly rootId: string };

function startResponse(result: StartResult): Response {
  switch (result.kind) {
    case "started":
      return Response.json(
        { threadId: result.threadId, rootId: result.rootId } satisfies StartImproveResponse,
        { status: result.created ? 201 : 200 },
      );
    case "not_configured":
      // The contract has no `improve_not_configured` code yet; the message names it.
      return apiErrorResponse({
        status: 409,
        code: "conflict",
        message: "improve_not_configured: set the Improve repo path first",
      });
    case "repo_invalid":
      return apiErrorResponse({ status: 400, code: "repo_invalid", message: result.message });
    case "bad_request":
    case "cycle":
      return apiErrorResponse({ status: 400, code: result.kind, message: result.message });
    case "not_found":
      return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
    case "conflict":
    case "waiting_on_sibling":
      return apiErrorResponse({ status: 409, code: result.kind, message: result.message });
    default: {
      const exhaustive: never = result;
      return exhaustive;
    }
  }
}

function badRequest(error: z.core.$ZodError): Response {
  const issue = error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
  return apiErrorResponse({
    status: 400,
    code: "bad_request",
    message: `${where}${issue?.message ?? "invalid request"}`,
  });
}

/** FR-1, as `POST /roots`: a bad `repoPath` is `repo_invalid`, not a generic `bad_request`. */
function configInvalid(error: z.core.$ZodError): Response {
  const repoIssue = error.issues.find((issue) => issue.path[0] === "repoPath");
  if (repoIssue === undefined) return badRequest(error);
  return apiErrorResponse({ status: 400, code: "repo_invalid", message: repoIssue.message });
}

export function createImproveFeature(options: ImproveFeatureOptions): ServerFeature {
  const sourceDir = options.sourceDir ?? import.meta.dirname;
  // One config write at a time: each rewrites the whole file from what it read.
  let configQueue: Promise<unknown> = Promise.resolve();

  return {
    name: "improve",
    routes({ api, paths, harness }) {
      const projection = options.threads.projection();
      const repoPath = () => resolveImproveRepoPath({ configJson: paths.configJson, sourceDir });
      const start = createImproveStarter({
        harness,
        projection,
        branches: options.threads.branches(),
        send: (threadId, input) => options.runs.send(threadId, input),
        target: async (projectId) => {
          if (projectId === undefined) {
            const path = await repoPath();
            return path === null ? null : { repoPath: path };
          }
          const project = options.projects?.().get(projectId);
          return project === undefined
            ? null
            : { repoPath: project.path, baseBranch: project.baseBranch };
        },
        context: BACKGROUND_CONTEXT,
      });
      async function state(): Promise<ImproveStateResponse> {
        await projection.ready();
        return { repoPath: await repoPath(), rootId: improveRootId(projection) };
      }

      api.get(apiRoutes.improveState.path, async (c) => c.json(await state()));

      api.put(
        apiRoutes.improveConfig.path,
        zValidator("json", apiRoutes.improveConfig.body, (result) =>
          result.success ? undefined : configInvalid(result.error),
        ),
        async (c) => {
          const check = await resolveRepo({ repoPath: c.req.valid("json").repoPath });
          if (check.kind === "invalid") {
            return apiErrorResponse({ status: 400, code: "repo_invalid", message: check.message });
          }
          const save = configQueue.then(() =>
            saveImproveRepoPath({ configJson: paths.configJson, repoPath: check.repo.path }),
          );
          configQueue = save.catch(() => undefined);
          await save;
          return c.json(await state());
        },
      );

      api.post(
        apiRoutes.startImprove.path,
        zValidator("json", apiRoutes.startImprove.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => startResponse(await start(c.req.valid("json"))),
      );

      const projectStart = apiRoutes.startProjectImprove;
      api.post(
        projectStart.path,
        zValidator("param", projectStart.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", projectStart.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const service = options.projects?.();
          await service?.ready();
          const project = service?.get(id);
          if (service === undefined || project === undefined || project.removedAt !== undefined) {
            return apiErrorResponse({
              status: 404,
              code: "not_found",
              message: `No project ${id}`,
            });
          }
          if (await service.pathMissing(id)) {
            return apiErrorResponse({
              status: 409,
              code: "conflict",
              message: `The folder of project ${project.name} is missing: ${project.path}`,
            });
          }
          // FR-I2: the driver always starts in Discuss.
          return startResponse(
            await start({ ...c.req.valid("json"), mode: "discuss", projectId: id }),
          );
        },
      );
    },
  };
}
