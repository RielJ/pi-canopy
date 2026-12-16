// CP3b-2: move schema into the contract
import {
  DiscardPlanRequestSchema,
  LaunchPlanRequestSchema,
  PlanParamsSchema,
  PlanResponseSchema,
  RestorePlanRequestSchema,
  UpdatePlanRequestSchema,
} from "../../api/endpoints";
import type { ContractRoute } from "../route";

/** Plans a thread proposed: edit, launch, discard, restore. */
export const planRoutes = {
  updatePlan: {
    method: "PUT",
    path: "/plans/:id",
    params: PlanParamsSchema,
    body: UpdatePlanRequestSchema,
    response: PlanResponseSchema,
  },
  launchPlan: {
    method: "POST",
    path: "/plans/:id/launch",
    params: PlanParamsSchema,
    body: LaunchPlanRequestSchema,
    response: PlanResponseSchema,
  },
  discardPlan: {
    method: "POST",
    path: "/plans/:id/discard",
    params: PlanParamsSchema,
    body: DiscardPlanRequestSchema,
    response: PlanResponseSchema,
  },
  restorePlan: {
    method: "POST",
    path: "/plans/:id/restore",
    params: PlanParamsSchema,
    body: RestorePlanRequestSchema,
    response: PlanResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
