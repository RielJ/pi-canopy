/**
 * `GET /status?projectId=` (loop factory FR-Q3, FR-U1): the ⋯ menu status card's Runs, Queue,
 * Version and env. The Server row comes from the sync socket; the Model row from project settings.
 */
import { zValidator } from "@hono/zod-validator";
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type { StatusView } from "@pi-canopy/shared/projects/status-view";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import { type BuildLimits, DEFAULT_BUILD_LIMITS, type ProjectOf } from "@/features/build/queue";
import type { RunsFeature } from "@/features/runs/feature";
import { type BuildInfo, readBuildInfo } from "./build-info";
import { statusView } from "./status-view";

export type StatusFeatureOptions = {
  /** Listed before this feature: its `activity()` works from `routes` on. */
  readonly runs: Pick<RunsFeature, "activity">;
  /** The same limits the runs feature schedules with. Default: cap 2, no project limits. */
  readonly limits?: () => BuildLimits;
  /** The same mapping the runs feature schedules with. Default: one bucket, `projectId` ignored. */
  readonly projectOf?: ProjectOf;
  /** Default: `readBuildInfo()` (short git commit of the server checkout, `NODE_ENV`). */
  readonly build?: () => Promise<BuildInfo>;
};

function badRequest(error: z.core.$ZodError): Response {
  const issue = error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
  return apiErrorResponse({
    status: 400,
    code: "bad_request",
    message: `${where}${issue?.message ?? "invalid request"}`,
  });
}

export function createStatusFeature(options: StatusFeatureOptions): ServerFeature {
  const limits = options.limits ?? (() => DEFAULT_BUILD_LIMITS);

  return {
    name: "status",
    routes({ api }) {
      // Read once: the build does not change while the server runs.
      const ready = (options.build ?? (() => readBuildInfo()))();
      api.get(
        apiRoutes.getStatus.path,
        zValidator("query", apiRoutes.getStatus.query, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { projectId } = c.req.valid("query");
          const view = statusView({
            activity: options.runs.activity(),
            limits: limits(),
            projectOf: options.projectOf,
            projectId,
            build: await ready,
          });
          return c.json(view satisfies StatusView);
        },
      );
    },
  };
}
