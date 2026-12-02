/**
 * The Improve feature. Loop factory (FR-I1, FR-I2): `POST /projects/:id/improve` starts a Discuss
 * driver in the project's Improve root. The W13 routes (`GET /improve`, `PUT /improve/config`,
 * `POST /improve`) and the `improve.repoPath` config key are gone; an old `config.json` that still
 * has the key loads, and the key is ignored.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type CreatedThreadResponse } from "@pi-canopy/shared/api/endpoints";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import type { EnabledExtensions } from "@/features/feature-roots/launch/feature-launch";
import type { RunsFeature } from "@/features/runs/feature";
import type { ProjectService } from "@/features/projects/project-service";
import type { ThreadsFeature } from "@/features/threads/feature";
import {
  createImproveStarter,
  type ImproveStarter,
  type ImproveTasks,
  type StartResult,
} from "./start";

export type ImproveFeatureOptions = {
  readonly threads: Pick<ThreadsFeature, "projection" | "branches" | "nameThread">;
  /** Start sends the first message through it. */
  readonly runs: Pick<RunsFeature, "send">;
  /**
   * The project registry, read per request (FR-I1). Absent: every `POST /projects/:id/improve`
   * is 404.
   */
  readonly projects?: { readonly service: () => ProjectService };
  /**
   * The project's enabled extensions, fixed on each new driver (FR-E8). Absent: the extensions
   * feature stamps them when the driver's first run starts.
   */
  readonly enabledExtensions?: EnabledExtensions;
  /**
   * Tracker FR-I2: the driver takes a task, read per Start. Absent: drivers take no task, and a
   * `taskId` is 404.
   */
  readonly tasks?: () => ImproveTasks | undefined;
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
    case "repo_invalid":
      return apiErrorResponse({ status: 400, code: "repo_invalid", message: result.message });
    case "bad_request":
    case "cycle":
      return apiErrorResponse({ status: 400, code: result.kind, message: result.message });
    case "not_found":
      return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
    case "conflict":
    case "waiting_on_sibling":
    case "task_taken":
      return apiErrorResponse({ status: 409, code: result.kind, message: result.message });
    default: {
      const exhaustive: never = result;
      return exhaustive;
    }
  }
}

export type ImproveFeature = ServerFeature & {
  /** The Start of `POST /projects/:id/improve`, built in `routes`; a driver's split uses it. */
  readonly starter: () => ImproveStarter | undefined;
};

export function createImproveFeature(options: ImproveFeatureOptions): ImproveFeature {
  let starter: ImproveStarter | undefined;
  return {
    name: "improve",
    requires: ["threads", "runs"],
    starter: () => starter,
    routes({ api, harness }) {
      const start = createImproveStarter({
        harness,
        projection: options.threads.projection(),
        branches: options.threads.branches(),
        send: (threadId, input) => options.runs.send(threadId, input),
        target: async (projectId) => {
          const project = options.projects?.service().get(projectId);
          return project === undefined
            ? null
            : { repoPath: project.path, baseBranch: project.baseBranch };
        },
        enabledExtensions: options.enabledExtensions,
        nameThread: options.threads.nameThread,
        ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
        context: BACKGROUND_CONTEXT,
      });
      starter = start;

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
          const service = options.projects?.service();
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
          return startResponse(await start({ ...c.req.valid("json"), projectId: id }));
        },
      );
    },
  };
}
