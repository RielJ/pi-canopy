/**
 * The plans server feature (W12): `GET /threads/:id/plans`, `PUT /plans/:id`, and
 * `POST /plans/:id/launch`, `/discard` and `/restore`, validated with the shared `apiRoutes`
 * schemas. It requires `threads`, whose plan store, branch service and projection it uses.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { zValidator } from "@hono/zod-validator";
import {
  apiRoutes,
  type ListPlansResponse,
  type PlanResponse,
} from "@pi-canopy/shared/api/endpoints";
import { threadRoleById } from "@pi-canopy/shared/threads/thread-role";
import type { Logger } from "pino";
import type { z } from "zod";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import {
  createFeatureLauncher,
  type EnabledExtensions,
  type PiRootLauncher,
} from "@/features/feature-roots/launch/feature-launch";
import { createRootPromoter } from "@/features/feature-roots/promote/promote-root";
import type { ProjectService } from "@/features/projects/project-service";
import type { ThreadsFeature } from "@/features/threads/feature";
import { supersededByFollowUp } from "./follow-up";
import { createPlanService, type PlanResult, type PlanService } from "./plan-service";
import { planView, planViews } from "./plan-views";

const invalid = (result: { success: boolean; error?: z.core.$ZodError }) =>
  result.success || result.error === undefined ? undefined : badRequest(result.error);

export type PlansFeature = ServerFeature & {
  /**
   * The card's Launch (`PlanService.launch`), with feature roots wired (FR-I6). The Improve
   * driver's `launch_plan` calls it (FR-I5). Throws before `routes` built the service.
   */
  readonly launch: PlanService["launch"];
  /**
   * Tree workflow U7: after `threadId`'s run ends, launch its pending spawns the user asked for
   * in that run (`autoLaunch`). A spawn whose run ended while the server was down stays on its
   * card for a click.
   */
  readonly runEnded: (threadId: string) => void;
};

export function createPlansFeature({
  threads,
  projects,
  enabledExtensions,
  piRoots,
}: {
  threads: Pick<ThreadsFeature, "plans" | "branches" | "projection">;
  /** Pi-engine feature roots; read per Launch, since that feature starts after this one. */
  piRoots?: () => PiRootLauncher;
  /** The project registry; feature roots read the project's base branch from it (FR-I6). */
  projects?: { readonly service: () => Pick<ProjectService, "get"> };
  /** The project's enabled extensions, stamped on each feature node (FR-E8). */
  enabledExtensions?: EnabledExtensions;
}): PlansFeature {
  let built: PlanService | undefined;
  let log: Logger | undefined;
  return {
    name: "plans",
    requires: ["threads"],
    launch(input) {
      if (built === undefined) throw new Error("plans: launch called before routes");
      return built.launch(input);
    },
    runEnded(threadId) {
      const service = built;
      if (service === undefined) return;
      const due = threads
        .plans()
        .list(threadId)
        .filter((plan) => plan.state === "pending" && plan.autoLaunch === true);
      for (const plan of due) {
        // The request id is the plan's, so a second run end launches nothing new.
        service
          .launch({ planId: plan.id, requestId: `auto-${plan.id}` })
          .then((result) => {
            if (result.kind !== "ok") log?.warn({ planId: plan.id, result }, "spawn launch failed");
          })
          .catch((err: unknown) => log?.error({ err, planId: plan.id }, "spawn launch failed"));
      }
    },
    routes({ api, harness, log: logger }) {
      log = logger;
      const plans = threads.plans();
      const projection = threads.projection();
      const features = createFeatureLauncher({
        harness,
        projection,
        projects: projects?.service(),
        enabledExtensions,
        piRoots,
        context: BACKGROUND_CONTEXT,
      });
      const service = createPlanService({
        plans,
        projection,
        branches: threads.branches(),
        features,
        promote: createRootPromoter({ harness, projection, context: BACKGROUND_CONTEXT }),
      });
      built = service;

      // A follow-up supersedes the thread's open proposal (`supersededByFollowUp`): the card
      // collapses to Plan discarded with Restore, and Graft stops waiting on it. Wraps the runs feature's send route, which lists this feature in `requires`.
      api.on("POST", apiRoutes.sendMessage.path, async (c, next) => {
        await next();
        const threadId = c.req.param("id");
        if (threadId === undefined || !c.res.ok) return undefined;
        await Promise.all([projection.ready(), plans.ready()]);
        const role = threadRoleById(threadId, (id) => projection.thread(id)?.doc);
        for (const plan of supersededByFollowUp(plans.list(threadId), role)) {
          const result = await service.discard(plan.id);
          if (result.kind !== "ok") {
            logger.warn({ planId: plan.id, result }, "follow-up did not discard the proposal");
          }
        }
        return undefined;
      });

      function respond(result: PlanResult): Response {
        switch (result.kind) {
          case "ok":
            return Response.json({
              plan: planView(projection, result.plan, { planOf: (id) => plans.get(id) }),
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
          const { requestId, confirmedWarnings } = c.req.valid("json");
          return respond(await service.launch({ planId: id, requestId, confirmedWarnings }));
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
