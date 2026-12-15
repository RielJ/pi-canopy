/**
 * Plan changes (W12.2): Edit plan, Discard, Restore and Launch. Each runs inside the plan store's
 * `exclusive`, so a read-check-write never interleaves with another one.
 *
 * Launch creates one branch per plan branch through `BranchService.addBranch`, dependencies first,
 * with requestId `plan:<planId>:<key>`. `BranchRequests` remembers each, so a launch that stopped
 * halfway (crash, error) finds the branches it already made and creates no duplicates when it runs
 * again, whatever its own `requestId`.
 *
 * A driver's plan (loop factory FR-I6, FR-I7) launches into the driver's feature root, created by
 * its first Launch (`feature-launch.ts`). Each node goes under its `parent`, is created without
 * `autoStart`, then gets its skills, extensions and `autoStart` in one commit, so it never starts
 * without them. The commit that marks the plan launched also counts the driver's wave.
 */
import { type Plan, type PlanBranch, planBranchParent } from "@pi-canopy/shared/threads/plan";
import { buildChains } from "@pi-canopy/shared/threads/plan-structure";
import type { FeatureBrief, FeatureLauncher } from "@/features/feature-roots/launch/feature-launch";
import type { RootPromoter } from "@/features/feature-roots/promote/promote-root";
import type { BranchService } from "@/features/threads/forks/branches";
import {
  livePlanWarnings,
  threadParentProblem,
  withParentTitles,
} from "@/features/threads/forks/propose-threads";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { planBlockers } from "./plan-after";
import type { PlanStore } from "./plan-store";

/** Request-id prefix of a plan launch's first build input (tree metrics read it). */
export const PLAN_LAUNCH_REQUEST_PREFIX = "plan:";

export type PlanResult =
  | { readonly kind: "ok"; readonly plan: Plan }
  | { readonly kind: "not_found"; readonly message: string }
  | { readonly kind: "conflict"; readonly message: string }
  | { readonly kind: "plan_launched"; readonly message: string };

export type PlanService = {
  update(input: { planId: string; branches: PlanBranch[] }): Promise<PlanResult>;
  discard(planId: string): Promise<PlanResult>;
  restore(planId: string): Promise<PlanResult>;
  /**
   * `brief` is the feature brief of a driver's first Launch (FR-I6 step 1); without it the
   * launcher writes one. Ignored for other plans and later Launches. `confirmedWarnings` are the
   * warnings the user launched anyway (W12.6); a pending plan with any other warning is a conflict.
   */
  launch(input: {
    planId: string;
    requestId: string;
    brief?: FeatureBrief;
    confirmedWarnings?: readonly string[];
  }): Promise<PlanResult>;
};

const NOT_FOUND = { kind: "not_found", message: "No such plan" } as const;
const LAUNCHED = { kind: "plan_launched", message: "The plan was already launched" } as const;

/** The requestId of the branch Launch creates for `key`: one per plan branch, ever. */
export function launchRequestId(planId: string, key: string): string {
  return `${PLAN_LAUNCH_REQUEST_PREFIX}${planId}:${key}`;
}

/** Branches in an order where every branch comes after the branches it depends on. */
function dependenciesFirst(branches: readonly PlanBranch[]): PlanBranch[] {
  const byKey = new Map(branches.map((branch) => [branch.key, branch]));
  const done = new Set<string>();
  const ordered: PlanBranch[] = [];
  function visit(branch: PlanBranch): void {
    if (done.has(branch.key)) return;
    // The stored plan has no cycles (`PlanBranchesSchema`); marking first stops one anyway.
    done.add(branch.key);
    // A node's parent node is created before it, like its dependencies (FR-I4).
    const parent = planBranchParent(branch);
    const keys = [
      ...(parent.kind === "branch" ? [parent.key] : []),
      ...branch.dependsOn.flatMap((dep) => (dep.kind === "branch" ? [dep.key] : [])),
    ];
    for (const key of keys) {
      const next = byKey.get(key);
      if (next !== undefined) visit(next);
    }
    ordered.push(branch);
  }
  for (const branch of branches) visit(branch);
  return ordered;
}

/**
 * A launched node's `dependsOn` thread ids: its listed dependencies that were created, led by its
 * parent when the parent is a Build node (thread-structure FR-P1). Order comes from nesting, so a
 * Build parent's children start when it is Done and build on its branch.
 */
function launchDependsOn(input: {
  readonly branch: PlanBranch;
  readonly branches: readonly PlanBranch[];
  readonly parentId: string;
  readonly threadIds: Readonly<Record<string, string>>;
  /** A live non-HEAD thread's mode; undefined for the HEAD or an unknown thread. */
  readonly threadMode: (threadId: string) => "discuss" | "build" | undefined;
}): string[] {
  const listed = input.branch.dependsOn.flatMap((dep) => {
    if (dep.kind === "thread") return [dep.threadId];
    const id = input.threadIds[dep.key];
    return id === undefined ? [] : [id];
  });
  const parent = planBranchParent(input.branch);
  let parentMode: "discuss" | "build" | undefined;
  if (parent.kind === "branch") {
    parentMode = input.branches.find((other) => other.key === parent.key)?.mode;
  } else if (parent.kind === "thread") {
    parentMode = input.threadMode(parent.threadId);
  }
  if (parentMode !== "build" || listed.includes(input.parentId)) return listed;
  return [input.parentId, ...listed];
}

/**
 * A node's parent thread id; undefined when its parent node was not created. `headId` is the
 * feature root for a feature plan, else the thread that proposed the plan.
 */
function nodeParentId(
  branch: PlanBranch,
  headId: string,
  threadIds: Readonly<Record<string, string>>,
): string | undefined {
  const parent = planBranchParent(branch);
  switch (parent.kind) {
    case "head":
      return headId;
    case "thread":
      return parent.threadId;
    case "branch":
      return threadIds[parent.key];
    default: {
      const exhaustive: never = parent;
      return exhaustive;
    }
  }
}

/**
 * NC6: `attached` is the server's record of stored files, never the client's. An edited branch
 * keeps the refs its plan had under the same key, so Edit plan cannot orphan a blob a launched
 * thread then needs, whatever the edited brief says.
 */
function keepAttached(branch: PlanBranch, before: readonly PlanBranch[]): PlanBranch {
  const { attached: _client, ...rest } = branch;
  const kept = before.find((old) => old.key === branch.key)?.attached;
  return kept === undefined ? rest : { ...rest, attached: kept };
}

export function createPlanService({
  plans,
  projection,
  branches,
  features,
  promote,
  now = Date.now,
}: {
  plans: PlanStore;
  projection: Pick<ThreadProjection, "ready" | "thread">;
  branches: Pick<BranchService, "addBranch">;
  /** Feature roots for drivers' plans (FR-I6). Without it every plan launches into its own root. */
  features?: FeatureLauncher | undefined;
  /**
   * Tree-roles FR-R2: a plan launching in a plain root's tree promotes the root first, so its
   * nodes are stamped and chained like a feature's (FR-R8). Without it plain trees stay plain.
   */
  promote?: RootPromoter | undefined;
  now?: () => number;
}): PlanService {
  /**
   * The root a plan's thread references point into: the plan's own root. A driver plan always
   * launches a new tree (multi-tree Grow FR-T1), so none of its thread references can be live:
   * undefined. It names other plans' trees only through `after`.
   */
  function targetRootId(plan: Plan): string | undefined {
    if (features?.improveRootOf(plan.threadId) !== undefined) return undefined;
    return projection.thread(plan.threadId)?.doc.rootId;
  }

  /** A message when a thread dependency or parent is not a live thread in `rootId`, else null. */
  function threadDependencyProblem(
    rootId: string | undefined,
    branchList: readonly PlanBranch[],
  ): string | null {
    const live = (threadId: string): boolean => {
      const doc = projection.thread(threadId)?.doc;
      return doc !== undefined && doc.deletedAt === undefined && doc.rootId === rootId;
    };
    for (const branch of branchList) {
      for (const dep of branch.dependsOn) {
        if (dep.kind === "thread" && !live(dep.threadId)) {
          return `"${branch.title}" depends on a thread that is not a live thread in this root`;
        }
      }
      const parent = planBranchParent(branch);
      if (parent.kind === "thread" && !live(parent.threadId)) {
        return `"${branch.title}" has a parent that is not a live thread in this root`;
      }
    }
    return null;
  }

  function change(planId: string, run: (plan: Plan) => Promise<PlanResult>): Promise<PlanResult> {
    return plans.exclusive(async () => {
      await projection.ready();
      const plan = plans.get(planId);
      return plan === undefined ? NOT_FOUND : run(plan);
    });
  }

  /** Where a driver plan's nodes go: the plan's own feature root, created on its first Launch. */
  type FeatureTarget = {
    readonly launcher: FeatureLauncher;
    readonly rootId: string;
    readonly projectId: string | undefined;
    /** U7: a node inside the tree proposed the plan (a spawn), not the tree's driver. */
    readonly spawn: boolean;
    /** A pi tree: its HEAD proposes the plan's nodes from its brief, so Launch spawns none. */
    readonly pi?: boolean;
  };

  async function featureTarget(
    plan: Plan,
    brief: FeatureBrief | undefined,
  ): Promise<FeatureTarget | { readonly message: string } | undefined> {
    if (features === undefined) return undefined;
    const rootId = projection.thread(plan.threadId)?.doc.rootId;
    if (promote !== undefined && rootId !== undefined) {
      const promoted = await promote(rootId);
      if (promoted.kind === "failed") {
        return { message: `Could not create the feature branch: ${promoted.message}` };
      }
    }
    const tree = features.treeOf(plan.threadId);
    if (tree !== undefined) {
      const problem = threadDependencyProblem(tree.rootId, plan.branches);
      if (problem !== null) return { message: problem };
      return { launcher: features, rootId: tree.rootId, projectId: tree.projectId, spawn: true };
    }
    const improve = features.improveRootOf(plan.threadId);
    if (improve === undefined) return undefined;
    // The plan's root is new, so no thread reference can point into it: check them first.
    const problem = threadDependencyProblem(undefined, plan.branches);
    if (problem !== null) return { message: problem };
    const waits = planBlockers({ plan, plans, projection });
    if ("message" in waits) return waits;
    const root = await features.ensureRoot({
      driverId: plan.threadId,
      plan,
      brief,
      waitsOn: waits.waitsOn,
    });
    if (root.kind === "conflict") return { message: root.message };
    return {
      launcher: features,
      rootId: root.rootId,
      projectId: improve.doc.projectId,
      spawn: false,
      pi: root.pi === true,
    };
  }

  async function launchPending(
    plan: Extract<Plan, { state: "pending" }>,
    requestId: string,
    brief: FeatureBrief | undefined,
  ): Promise<PlanResult> {
    const feature = await featureTarget(plan, brief);
    if (feature !== undefined && "message" in feature) {
      return { kind: "conflict", message: feature.message };
    }
    if (feature === undefined) {
      const problem = threadDependencyProblem(targetRootId(plan), plan.branches);
      if (problem !== null) return { kind: "conflict", message: problem };
    }
    const threadIds: Record<string, string> = {};
    // U6: launch is parents first, so a chain's first node has its id before the rest are stamped.
    const chains = feature === undefined ? [] : buildChains(plan.branches);
    const chainOf = (key: string) => {
      const chain = chains.find((keys) => keys.includes(key));
      const first = chain?.[0] === undefined ? undefined : threadIds[chain[0]];
      if (chain === undefined || first === undefined) return undefined;
      return { firstId: first, index: chain.indexOf(key), length: chain.length };
    };
    const threadMode = (threadId: string) => {
      const doc = projection.thread(threadId)?.doc;
      return doc === undefined || doc.kind === "head" ? undefined : doc.mode;
    };
    const spawned = feature?.pi === true ? [] : dependenciesFirst(plan.branches);
    for (const branch of spawned) {
      const parentId = nodeParentId(branch, feature?.rootId ?? plan.threadId, threadIds);
      if (parentId === undefined) {
        return { kind: "conflict", message: `"${branch.title}" has no parent node` };
      }
      const dependsOn = launchDependsOn({
        branch,
        branches: plan.branches,
        parentId,
        threadIds,
        threadMode,
      });
      // A node launched a moment ago has no entry yet; give it one so its children can branch.
      await features?.anchorParent(parentId);
      const result = await branches.addBranch({
        parentId,
        requestId: launchRequestId(plan.id, branch.key),
        title: branch.title,
        brief: branch.brief,
        mode: branch.mode,
        dependsOn,
        tags: branch.tags,
        // A feature node starts once `stampNode` gave it its skills and extensions.
        autoStart: feature === undefined,
        planId: plan.id,
        ...(branch.attached === undefined ? {} : { attached: branch.attached }),
      });
      switch (result.kind) {
        case "created":
        case "existing":
          threadIds[branch.key] = result.threadId;
          await feature?.launcher.stampNode({
            nodeId: result.threadId,
            projectId: feature.projectId,
            branch,
            chain: chainOf(branch.key),
          });
          break;
        case "not_found":
          return { kind: "not_found", message: result.message };
        case "conflict":
        case "bad_request":
        case "cycle":
          return { kind: "conflict", message: result.message };
        default: {
          const exhaustive: never = result;
          return exhaustive;
        }
      }
    }
    const launched = await plans.put(
      {
        ...plan,
        state: "launched",
        launched: {
          requestId,
          threadIds,
          ...(feature?.pi === true ? { piRootId: feature.rootId } : {}),
        },
        updatedAt: now(),
      },
      feature === undefined || feature.spawn
        ? undefined
        : (tx) => feature.launcher.countWave(tx, plan.threadId),
    );
    return { kind: "ok", plan: launched };
  }

  return {
    update: ({ planId, branches: next }) =>
      change(planId, async (plan) => {
        if (plan.state === "launched") return LAUNCHED;
        if (plan.state === "discarded") {
          return { kind: "conflict", message: "Restore the plan before editing it" };
        }
        const problem =
          threadDependencyProblem(targetRootId(plan), next) ??
          threadParentProblem({ branches: next, projection });
        if (problem !== null) return { kind: "conflict", message: problem };
        // F52: a thread parent's title comes from the thread list, as on create, never the client.
        const branchList = withParentTitles({
          branches: next.map((branch) => keepAttached(branch, plan.branches)),
          titleOf: (id) => projection.thread(id)?.doc.title,
        });
        return {
          kind: "ok",
          plan: await plans.put({ ...plan, branches: branchList, updatedAt: now() }),
        };
      }),

    discard: (planId) =>
      change(planId, async (plan) => {
        if (plan.state === "launched") return LAUNCHED;
        if (plan.state === "discarded") return { kind: "ok", plan };
        return {
          kind: "ok",
          plan: await plans.put({ ...plan, state: "discarded", updatedAt: now() }),
        };
      }),

    restore: (planId) =>
      change(planId, async (plan) => {
        if (plan.state === "launched") return LAUNCHED;
        if (plan.state === "pending") return { kind: "ok", plan };
        return {
          kind: "ok",
          plan: await plans.put({ ...plan, state: "pending", updatedAt: now() }),
        };
      }),

    launch: ({ planId, requestId, brief, confirmedWarnings = [] }) =>
      change(planId, async (plan) => {
        switch (plan.state) {
          case "launched":
            return plan.launched.requestId === requestId ? { kind: "ok", plan } : LAUNCHED;
          case "discarded":
            return { kind: "conflict", message: "Restore the plan before launching it" };
          case "pending": {
            const unconfirmed = livePlanWarnings({ branches: plan.branches, projection }).filter(
              (warning) => !confirmedWarnings.includes(warning),
            );
            if (unconfirmed.length > 0) {
              return {
                kind: "conflict",
                message: `Launch anyway to accept: ${unconfirmed.join("; ")}`,
              };
            }
            return launchPending(plan, requestId, brief);
          }
          default: {
            const exhaustive: never = plan;
            return exhaustive;
          }
        }
      }),
  };
}
