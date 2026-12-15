import { z } from "zod";
import { AttachedRefListSchema } from "./brief-attachments";
import { ModelTierSchema } from "./model-tier";
import { AcceptListSchema, AcceptManualListSchema } from "./accept";
import { findDependencyCycle } from "./dependencies";
import { ExtensionIdSchema, SkillNameSchema } from "./picks";
import { checkPlanStructure, OwnedPathSchema } from "./plan-structure";
import { TagListInputSchema, TagListSchema } from "./tags";
import { ThreadModeSchema } from "./thread-fields";

/**
 * Plans (spec W12, FR-15). `propose_threads` writes a pending plan instead of threads. Plans live
 * in the session-scoped document family `canopy.plans`, one document per plan, keyed by plan id;
 * the document value is a `Plan` (its `id` repeats the key). Launch creates the branches and moves
 * the plan to `launched`, once. Discard and Restore move it between `pending` and `discarded`.
 *
 * State moves: pending → discarded (Discard), discarded → pending (Restore), pending → launched
 * (Launch). `launched` is final. Edit (`PUT /plans/:id`) is allowed only while `pending`.
 */

/**
 * The most branches we recommend in one plan. It is advice, not a limit: a bigger plan saves and
 * launches, and the card and the agent's tool description mention the recommendation.
 */
export const RECOMMENDED_PLAN_BRANCHES = 20;

/** True when a plan of `count` branches is bigger than we recommend. */
export function overRecommendedPlanSize(count: number): boolean {
  return count > RECOMMENDED_PLAN_BRANCHES;
}

/** Most trees one driver plan waits for (multi-tree Grow FR-W1). */
export const MAX_PLAN_AFTER = 8;

/**
 * A branch key: stable identity of a branch inside its plan, unique within the plan. The server
 * assigns `planBranchKey(i)` to the branches of a `propose_threads` call (call order); Edit plan
 * keeps existing keys and the web picks a fresh one for an added branch.
 */
export const PlanBranchKeySchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, {
  message: "a branch key is 1-40 lowercase letters, digits or -",
});
export type PlanBranchKey = z.infer<typeof PlanBranchKeySchema>;

/** The key the server gives the branch at `index` (0-based) of a `propose_threads` call. */
export function planBranchKey(index: number): PlanBranchKey {
  return `b${index + 1}`;
}

/**
 * One dependency of a plan branch: another branch of the same plan, or an existing live thread in
 * the plan's root (FR-11). At Launch, `branch` entries map to the new thread ids.
 */
export const PlanDependencySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("branch"), key: PlanBranchKeySchema }),
  z.strictObject({ kind: z.literal("thread"), threadId: z.string().min(1) }),
]);
export type PlanDependency = z.infer<typeof PlanDependencySchema>;

/**
 * Where a plan node is created (loop factory FR-I4): under the root's HEAD, under an existing live
 * thread of the (feature) root, or under a node earlier in the same plan. Absent reads as `head`.
 *
 * A `thread` parent's `title` (F48) is the parent's title when the plan was proposed, written by
 * the server from its thread list so the plan card can name a parent it can no longer look up (a
 * deleted thread, another project). Plans from before F48 have none.
 */
export const PlanParentSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("head") }),
  z.strictObject({
    kind: z.literal("thread"),
    threadId: z.string().min(1),
    title: z
      .string()
      .min(1)
      .optional()
      .describe("Set by the server from the thread's title. Leave it out."),
  }),
  z.strictObject({ kind: z.literal("branch"), key: PlanBranchKeySchema }),
]);
export type PlanParent = z.infer<typeof PlanParentSchema>;

const Title = z.string().trim().min(1).max(200);
const Brief = z.string().trim().min(1);

export const PlanBranchSchema = z.strictObject({
  key: PlanBranchKeySchema,
  title: Title,
  /** Markdown; sent as the branch's first message when it starts. */
  brief: Brief,
  mode: ThreadModeSchema,
  dependsOn: z.array(PlanDependencySchema),
  tags: TagListSchema,
  /** Loop factory FR-I4. Absent reads as `{ kind: "head" }` (every plan from before LF). */
  parent: PlanParentSchema.optional(),
  /** Skills inlined in the node's `thread_skills` section, in pick order (FR-S4). Absent: `[]`. */
  skills: z.array(SkillNameSchema).optional(),
  /** Skills prepended to the node's first user turn (FR-S5); a subset of `skills`. Absent: `[]`. */
  runFirst: z.array(SkillNameSchema).optional(),
  /** Extensions added to the project's enabled set for the node (FR-E8). Absent: `[]`. */
  extensions: z.array(ExtensionIdSchema).optional(),
  /**
   * Repository path prefixes a Build node changes (thread-structure FR-P2). Build nodes should set
   * it and Discuss nodes leave it off; a plan that does not gets a warning (`planWarnings`).
   */
  owns: z.array(OwnedPathSchema).optional(),
  /**
   * Escalation notes (thread-structure FR-E2): topics whose questions go to the user, not the
   * parent. Absent: `[]`.
   */
  askUser: z.array(z.string().trim().min(1)).optional(),
  /**
   * Tree workflow K3: commands the gate runs before a Build node is Done. A Build node without
   * `accept` or `acceptManual` gets a warning (`planWarnings`); its gate then reports `none`.
   */
  accept: AcceptListSchema.optional(),
  /** K3: bars no command can check, judged by a reviewer (or by you, when `needsYou`). */
  acceptManual: AcceptManualListSchema.optional(),
  /** K3, Discuss nodes only: a cheap reviewer checks the outcome before it is Done. */
  review: z.boolean().optional(),
  /** K9: the node's model size. Absent: its role's (a Build node's is `mid`). */
  model: ModelTierSchema.optional(),
  /**
   * The files `propose_threads` `attach` stored for the node, with their blob shas: the data behind
   * the brief's "Attached files" lines. Set by the server only (Edit plan keeps what the plan had).
   * Absent: `[]`.
   */
  attached: AttachedRefListSchema.optional(),
});
export type PlanBranch = z.infer<typeof PlanBranchSchema>;

/** The node's parent with the absent-reads-as-head default applied. */
export function planBranchParent(branch: Pick<PlanBranch, "parent">): PlanParent {
  return branch.parent ?? { kind: "head" };
}

/** A plan branch from Edit plan: tags are normalised (FR-11a) before they are checked. */
export const PlanBranchInputSchema = PlanBranchSchema.extend({ tags: TagListInputSchema });
export type PlanBranchInput = z.input<typeof PlanBranchInputSchema>;

type BranchShape = Pick<PlanBranch, "key" | "dependsOn" | "parent" | "skills" | "runFirst">;

/** The `runFirst` names that are not in `skills` (FR-I4); empty when the pick is valid. */
export function runFirstOutsideSkills(input: {
  skills?: readonly string[] | undefined;
  runFirst?: readonly string[] | undefined;
}): string[] {
  const skills = new Set(input.skills ?? []);
  return (input.runFirst ?? []).filter((name) => !skills.has(name));
}

function dependencyKey(dep: PlanDependency): string {
  return dep.kind === "branch" ? `branch:${dep.key}` : `thread:${dep.threadId}`;
}

/**
 * Checks that hold across the branches of one plan: unique keys, unique dependencies per branch,
 * `branch` dependencies name another branch of the plan, and branch dependencies have no cycle.
 */
function checkBranches(branches: readonly BranchShape[], ctx: z.RefinementCtx): void {
  const keys = new Set<string>();
  branches.forEach((branch, i) => {
    if (keys.has(branch.key)) {
      ctx.addIssue({ code: "custom", message: `duplicate key "${branch.key}"`, path: [i, "key"] });
    }
    const parent = planBranchParent(branch);
    // Checked before `keys.add`, so a node names only an earlier node: parents never form a cycle.
    if (parent.kind === "branch" && !keys.has(parent.key)) {
      ctx.addIssue({
        code: "custom",
        message: `parent "${parent.key}" is not a branch earlier in the plan`,
        path: [i, "parent"],
      });
    }
    keys.add(branch.key);
    for (const name of runFirstOutsideSkills(branch)) {
      ctx.addIssue({
        code: "custom",
        message: `runFirst skill "${name}" is not in skills`,
        path: [i, "runFirst"],
      });
    }
  });
  branches.forEach((branch, i) => {
    const seen = new Set<string>();
    branch.dependsOn.forEach((dep, j) => {
      const id = dependencyKey(dep);
      if (seen.has(id)) {
        ctx.addIssue({
          code: "custom",
          message: "duplicate dependency",
          path: [i, "dependsOn", j],
        });
      }
      seen.add(id);
      if (dep.kind !== "branch") return;
      if (dep.key === branch.key) {
        ctx.addIssue({
          code: "custom",
          message: "a branch cannot depend on itself",
          path: [i, "dependsOn", j],
        });
      } else if (!keys.has(dep.key)) {
        ctx.addIssue({
          code: "custom",
          message: `no branch with key "${dep.key}"`,
          path: [i, "dependsOn", j],
        });
      }
    });
  });
  const cycle = findDependencyCycle(
    branches.map((branch) => ({
      id: branch.key,
      dependsOn: branch.dependsOn.flatMap((dep) => (dep.kind === "branch" ? [dep.key] : [])),
    })),
  );
  if (cycle !== null && cycle.length > 2) {
    ctx.addIssue({ code: "custom", message: `dependency cycle: ${cycle.join(" → ")}` });
  }
}

/**
 * The branches of a stored plan. The structure rules (`checkPlanStructure`) are not checked here,
 * so plans written before them still load; `NewPlanBranchesSchema` checks them on write.
 */
export const PlanBranchesSchema = z.array(PlanBranchSchema).min(1).superRefine(checkBranches);

/**
 * The branches of a new plan (`propose_threads`): stored checks and the structure errors. Policy
 * rules (K3 bars, child counts, chains) only warn: `planWarnings`.
 */
export const NewPlanBranchesSchema = PlanBranchesSchema.superRefine(checkPlanStructure);

/** The branches of an Edit plan request (`PUT /plans/:id`), structure rules included. */
export const PlanBranchesInputSchema = z
  .array(PlanBranchInputSchema)
  .min(1)
  .superRefine(checkBranches)
  .superRefine(checkPlanStructure);

const PlanBase = z.object({
  id: z.string().min(1),
  /** The thread whose agent proposed the plan. */
  threadId: z.string().min(1),
  /** The `propose_threads` tool call; the card renders at this call in the transcript. */
  toolCallId: z.string().min(1),
  /** Replay key: `api.taskId` of the `propose_threads` call, so a rerun finds this plan. */
  taskId: z.string().min(1),
  branches: PlanBranchesSchema,
  /**
   * Multi-tree Grow FR-W1, driver plans: ids of this driver's other plans whose trees must merge
   * before this plan's tree starts. Absent: it starts at launch.
   */
  after: z.array(z.string().min(1)).min(1).max(MAX_PLAN_AFTER).optional(),
  /**
   * Tree workflow U7: a spawn the user asked for in the spawner's current turn. It launches when
   * that turn ends, without a click. Absent: it waits on the card.
   */
  autoLaunch: z.literal(true).optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const PlanStateSchema = z.enum(["pending", "discarded", "launched"]);
export type PlanState = z.infer<typeof PlanStateSchema>;

/** Launch outcome: the request that launched the plan and the thread created per branch key. */
export const PlanLaunchSchema = z.object({
  requestId: z.string().min(1),
  /** Branch key → created thread id, one entry per branch. */
  threadIds: z.record(PlanBranchKeySchema, z.string().min(1)),
  /**
   * The plan launched a pi tree (option1-rewrite.md R4): its HEAD got the plan in its brief and
   * proposes the nodes itself, so `threadIds` may name fewer branches, or none.
   */
  piRootId: z.string().min(1).optional(),
});
export type PlanLaunch = z.infer<typeof PlanLaunchSchema>;

/** One `canopy.plans` document (W12). */
export const PlanSchema = z.discriminatedUnion("state", [
  PlanBase.extend({ state: z.literal("pending") }),
  PlanBase.extend({ state: z.literal("discarded") }),
  PlanBase.extend({ state: z.literal("launched"), launched: PlanLaunchSchema }).refine(
    (plan) =>
      plan.launched.piRootId !== undefined ||
      plan.branches.every((branch) => plan.launched.threadIds[branch.key] !== undefined),
    { message: "launched.threadIds must name a thread for every branch", path: ["launched"] },
  ),
]);
export type Plan = z.infer<typeof PlanSchema>;
