import { z } from "zod";
import { ShortIdSchema } from "../keys";
import { RequestIdSchema } from "../route";
import { ThreadStatusSchema } from "../threads/thread-fields";
import { PlanBranchesInputSchema, PlanBranchKeySchema, PlanBranchSchema } from "./plan";

/** One dependency of a plan card's branch, with what the card shows for a thread dependency. */
export const PlanDependencyViewSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("branch"), key: PlanBranchKeySchema }),
  /** `title` and `shortId` are null when the thread was deleted after the plan was made. */
  z.object({
    kind: z.literal("thread"),
    threadId: z.string().min(1),
    shortId: ShortIdSchema.nullable(),
    title: z.string().nullable(),
  }),
]);
export type PlanDependencyView = z.infer<typeof PlanDependencyViewSchema>;

/** One branch of a plan card (W12.2). */
export const PlanBranchViewSchema = PlanBranchSchema.extend({
  dependsOn: z.array(PlanDependencyViewSchema),
});
export type PlanBranchView = z.infer<typeof PlanBranchViewSchema>;

/** A launched branch with its live thread. `thread` is null when it was deleted after Launch. */
export const LaunchedPlanBranchViewSchema = PlanBranchViewSchema.extend({
  thread: z
    .object({
      id: z.string().min(1),
      rootId: z.string().min(1),
      shortId: ShortIdSchema,
      status: ThreadStatusSchema,
    })
    .nullable(),
});
export type LaunchedPlanBranchView = z.infer<typeof LaunchedPlanBranchViewSchema>;

const PlanViewBase = z.object({
  id: z.string().min(1),
  threadId: z.string().min(1),
  /** The card renders at this `propose_threads` tool call. */
  toolCallId: z.string().min(1),
  createdAt: z.number(),
  updatedAt: z.number(),
  /**
   * The plans whose trees must merge before this one starts, each with its tree's title once
   * launched, else its first node's. Absent: it starts at launch.
   */
  after: z.array(z.object({ planId: z.string().min(1), title: z.string() })).optional(),
});

/**
 * A plan card, by `state`:
 * - `pending`: Launch N branches, Edit plan, Discard.
 * - `discarded`: "Plan discarded (N branches)" with Restore.
 * - `launched`: each branch with its live status.
 */
export const PlanViewSchema = z.discriminatedUnion("state", [
  PlanViewBase.extend({
    state: z.literal("pending"),
    branches: z.array(PlanBranchViewSchema),
    /**
     * The recommendations the plan breaks. The card lists them and Launch sends them back as
     * `confirmedWarnings`. Absent: the plan keeps them all.
     */
    warnings: z.array(z.string()).optional(),
  }),
  PlanViewBase.extend({ state: z.literal("discarded"), branches: z.array(PlanBranchViewSchema) }),
  PlanViewBase.extend({
    state: z.literal("launched"),
    branches: z.array(LaunchedPlanBranchViewSchema),
  }),
]);
export type PlanView = z.infer<typeof PlanViewSchema>;
/** A plan the user can still edit, discard or launch. */
export type PendingPlanView = Extract<PlanView, { state: "pending" }>;

/** `:id` of a plan route. */
export const PlanParamsSchema = z.object({ id: z.string().min(1) });
export type PlanParams = z.infer<typeof PlanParamsSchema>;

export const PlanResponseSchema = z.object({ plan: PlanViewSchema });
export type PlanResponse = z.infer<typeof PlanResponseSchema>;

/**
 * Edit plan, Save: replaces the branches; the plan stays pending. Each branch is replaced whole, so
 * the client sends back the fields it has no control for. 409 `plan_launched` after Launch, 409
 * `conflict` while discarded or when a thread dependency or parent is not a live thread of the
 * plan's root.
 */
export const UpdatePlanRequestSchema = z.object({
  requestId: RequestIdSchema,
  branches: PlanBranchesInputSchema,
});
export type UpdatePlanRequest = z.infer<typeof UpdatePlanRequestSchema>;

/**
 * Creates every branch, once per `requestId`. 409 `plan_launched` for another `requestId` after
 * Launch; 409 `conflict` while discarded, or while the plan has a warning `confirmedWarnings` does
 * not list.
 */
export const LaunchPlanRequestSchema = z.object({
  requestId: RequestIdSchema,
  /** The card's warnings the user launched anyway. */
  confirmedWarnings: z.array(z.string()).optional(),
});
export type LaunchPlanRequest = z.infer<typeof LaunchPlanRequestSchema>;

/** pending → discarded; a no-op when discarded. 409 `plan_launched`. */
export const DiscardPlanRequestSchema = z.object({ requestId: RequestIdSchema });
export type DiscardPlanRequest = z.infer<typeof DiscardPlanRequestSchema>;

/** discarded → pending; a no-op when pending. 409 `plan_launched`. */
export const RestorePlanRequestSchema = z.object({ requestId: RequestIdSchema });
export type RestorePlanRequest = z.infer<typeof RestorePlanRequestSchema>;
