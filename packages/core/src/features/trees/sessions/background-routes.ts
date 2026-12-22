/** A thread's background runs, and one member's prompt or output. */
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { BackgroundSources } from "./background-sources";

const notFound = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 404, code: "not_found", message });

export function registerBackgroundRoutes({
  api,
  sources,
}: {
  api: Hono<ApiEnv>;
  sources: Pick<BackgroundSources, "runs" | "memberFile">;
}): void {
  registerRoute<typeof contractRoutes.listBackgroundRuns, ApiEnv>(
    api,
    contractRoutes.listBackgroundRuns,
    async ({ params: { id } }) => {
      const runs = await sources.runs(id);
      if (runs === undefined) throw notFound(`No thread ${id}`);
      return { runs: [...runs] };
    },
  );

  registerRoute<typeof contractRoutes.backgroundMemberFile, ApiEnv>(
    api,
    contractRoutes.backgroundMemberFile,
    async ({ params }) => {
      const found = await sources.memberFile(params);
      if (found === undefined) throw notFound(`No member ${params.key} in run ${params.runId}`);
      return found;
    },
  );
}
