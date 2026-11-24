/**
 * The plans server feature (W12): `GET /threads/:id/plans`, `PUT /plans/:id`, and
 * `POST /plans/:id/launch`, `/discard` and `/restore`, validated with the shared `apiRoutes`
 * schemas. It is listed after `threads`, whose plan store, branch service and projection it uses.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { zValidator } from "@hono/zod-validator";
import {
  apiRoutes,
  type ListPlansResponse,
  type PlanResponse,
} from "@pi-canopy/shared/api/endpoints";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import {
  createFeatureLauncher,
  type EnabledExtensions,
} from "@/features/feature-roots/launch/feature-launch";
import type { ProjectService } from "@/features/projects/project-service";
import type { ThreadsFeature } from "@/features/threads/feature";
import { createPlanService, type PlanResult, type PlanService } from "./plan-service";
import { planView, planViews } from "./plan-views";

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

export type PlansFeature = ServerFeature & {
  /**
   * The card's Launch (`PlanService.launch`), with feature roots wired (FR-I6). The Improve
   * driver's `launch_plan` calls it (FR-I5). Throws before `routes` built the service.
   */
  readonly launch: PlanService["launch"];
};

export function createPlansFeature({
  threads,
  projects,
  enabledExtensions,
}: {
  threads: Pick<ThreadsFeature, "plans" | "branches" | "projection">;
  /** The project registry; feature roots read the project's base branch from it (FR-I6). */
  projects?: () => Pick<ProjectService, "get">;
  /** The project's enabled extensions, stamped on each feature node (FR-E8). */
  enabledExtensions?: EnabledExtensions;
}): PlansFeature {
  let built: PlanService | undefined;
  return {
    name: "plans",
    launch(input) {
      if (built === undefined) throw new Error("plans: launch called before routes");
      return built.launch(input);
    },
    routes({ api, harness }) {
      const plans = threads.plans();
      const projection = threads.projection();
      const features = createFeatureLauncher({
        harness,
        projection,
        projects: projects?.(),
        enabledExtensions,
        context: BACKGROUND_CONTEXT,
      });
      const service = createPlanService({
        plans,
        projection,
        branches: threads.branches(),
        features,
      });
      built = service;

      function respond(result: PlanResult): Response {
        switch (result.kind) {
          case "ok":
            return Response.json({
              plan: planView(projection, result.plan),
            } satisfies PlanResponse);
          case "not_found":
            return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
          case "conflict":
            return apiErrorResponse({ status: 409, code: "conflict", message: result.message });
          case "plan_launched":
            return apiErrorResponse({
              status: 409,
              code: "plan_launched",
              message: result.message,
            });
          default: {
            const exhaustive: never = result;
            return exhaustive;
          }
        }
      }

      api.get(
        apiRoutes.listPlans.path,
        zValidator("param", apiRoutes.listPlans.params, invalid),
        async (c) => {
          const { id } = c.req.valid("param");
          await Promise.all([projection.ready(), plans.ready()]);
          const thread = projection.thread(id);
          if (thread === undefined || thread.doc.deletedAt !== undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
          }
          return c.json({
            plans: planViews(projection, plans.list(id)),
          } satisfies ListPlansResponse);
        },
      );

      api.put(
        apiRoutes.updatePlan.path,
        zValidator("param", apiRoutes.updatePlan.params, invalid),
        zValidator("json", apiRoutes.updatePlan.body, invalid),
        async (c) => {
          const { id } = c.req.valid("param");
          const { branches } = c.req.valid("json");
          return respond(await service.update({ planId: id, branches }));
        },
      );

      api.post(
        apiRoutes.launchPlan.path,
        zValidator("param", apiRoutes.launchPlan.params, invalid),
        zValidator("json", apiRoutes.launchPlan.body, invalid),
        async (c) => {
          const { id } = c.req.valid("param");
          const { requestId } = c.req.valid("json");
          return respond(await service.launch({ planId: id, requestId }));
        },
      );

      api.post(
        apiRoutes.discardPlan.path,
        zValidator("param", apiRoutes.discardPlan.params, invalid),
        zValidator("json", apiRoutes.discardPlan.body, invalid),
        async (c) => respond(await service.discard(c.req.valid("param").id)),
      );

      api.post(
        apiRoutes.restorePlan.path,
        zValidator("param", apiRoutes.restorePlan.params, invalid),
        zValidator("json", apiRoutes.restorePlan.body, invalid),
        async (c) => respond(await service.restore(c.req.valid("param").id)),
      );
    },
  };
}
