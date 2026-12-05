/**
 * `propose_threads({ threads })` (spec FR-15, W12): the calling thread's agent proposes branches.
 * The tool writes a pending plan (`createProposePlan`) and creates no thread; Launch creates them.
 * Split with AI (W12.4) still creates DRAFT branches directly through `createProposeThreads`:
 *
 * - `dependsOnTitles` name siblings by exact title: branches of the open group or of the same call.
 *   They resolve with the shared `resolveDependsOnTitles`, so every target is a sibling, and every
 *   resulting list is checked with the shared `validateDependsOn` (no duplicates, no cycles) before
 *   anything is created, so a bad call creates nothing. Only the call's own branches can depend on
 *   a new branch, so a cycle can only run through them: the siblings are graph enough. `addBranch`
 *   checks each list again against the whole root (FR-11).
 * - Branches are created through `BranchService.addBranch`, dependencies first. Each gets the
 *   request id `propose:<taskId>:<index>`, recorded in `canopy.branchRequests` in its creating
 *   commit. A rerun of the same call after a crash (same `api.taskId`) finds the branches it already
 *   created by those ids and creates only the rest: no duplicates.
 */
import type { Context } from "@earendil-works/chord/context";
import { defineTool, type Harness, type ToolRegistration } from "@earendil-works/pi-durable";
import {
  proposeThreadsResultText,
  PROPOSE_THREADS_TOOL_NAME,
  type ProposePlanResult,
  type ProposedThread,
  ProposeThreadsArgsSchema,
  type SplitThread,
  type ProposeThreadsResult,
} from "@pi-canopy/shared/threads/agent-tools";
import {
  type DependencyNode,
  type DependencyThread,
  formatDependsOnError,
  resolveDependsOnTitles,
  validateDependsOn,
} from "@pi-canopy/shared/threads/dependencies";
import {
  NewPlanBranchesSchema,
  type PlanBranch,
  planBranchKey,
  type PlanParent,
  RECOMMENDED_PLAN_BRANCHES,
} from "@pi-canopy/shared/threads/plan";
import {
  planStructureIssues,
  planWarnings,
  type StructureThread,
} from "@pi-canopy/shared/threads/plan-structure";
import type { BuildExecution } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { z } from "zod";
import { isTreeNode } from "@/features/feature-roots/is-feature-root";
import type { PlanStore } from "@/features/plans/plan-store";
import type { BlobStore } from "@/features/context-economy/blob-store";
import { type AttachedThread, attachFiles } from "./attach-files";
import type { BranchService } from "./branches";
import { openGroup, type SplitRef } from "./fork-groups";
import type { RoleModels } from "../role-model";
import type { ThreadProjection } from "../views/projection";
import { BranchRequests } from "../thread-docs";

/** A branch of the open group as the planner sees it. */
export type ExistingSibling = DependencyNode & { readonly title: string };

/** One branch to create: its index in the call and its dependencies (ids or call indexes). */
export type PlannedBranch = {
  readonly index: number;
  readonly dependsOn: readonly ({ kind: "id"; id: string } | { kind: "new"; index: number })[];
};

export type ProposalPlan =
  | { readonly ok: true; readonly order: readonly PlannedBranch[] }
  | { readonly ok: false; readonly message: string };

/** The shared root of the siblings `planProposal` checks; any constant works. */
const GROUP_ROOT = "group";

/** Placeholder id of the call's branch `index`; never a real thread id (those are decimal). */
function placeholder(index: number): string {
  return `new:${index}`;
}

function placeholderIndex(id: string): number | undefined {
  const match = /^new:(\d+)$/.exec(id);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/**
 * Pure: resolve and check a call's dependencies and return the creation order. `created` maps a
 * call index to the thread an earlier run of the same call already created.
 */
export function planProposal(input: {
  readonly threads: readonly SplitThread[];
  readonly siblings: readonly ExistingSibling[];
  readonly created: ReadonlyMap<number, string>;
}): ProposalPlan {
  const createdIds = new Set(input.created.values());
  const existing = input.siblings.filter((sibling) => !createdIds.has(sibling.id));
  const idOf = (index: number) => input.created.get(index) ?? placeholder(index);
  const titled = [
    ...existing.map(({ id, title }) => ({ id, title })),
    ...input.threads.map((thread, index) => ({ id: idOf(index), title: thread.title })),
  ];

  const resolved: string[][] = [];
  for (const thread of input.threads) {
    const result = resolveDependsOnTitles({
      titles: thread.dependsOnTitles ?? [],
      siblings: titled,
    });
    if (!result.ok) {
      const what =
        result.error.kind === "unknown_title" ? "no sibling has" : "several siblings have";
      return {
        ok: false,
        message: `"${thread.title}": ${what} the title ${result.error.titles.map((t) => `"${t}"`).join(", ")}`,
      };
    }
    resolved.push([...result.ids]);
  }

  // Siblings share one root and one parent, so the root and parent ids here are placeholders.
  const sibling = (node: DependencyNode): DependencyThread => ({
    ...node,
    rootId: GROUP_ROOT,
    parentId: null,
  });
  const nodes: DependencyThread[] = [
    ...existing.map(sibling),
    ...input.threads.map((_, index) =>
      sibling({ id: idOf(index), dependsOn: resolved[index] ?? [] }),
    ),
  ];
  for (const [index, thread] of input.threads.entries()) {
    const check = validateDependsOn({
      thread: { id: idOf(index), rootId: GROUP_ROOT },
      dependsOn: resolved[index] ?? [],
      threads: nodes,
    });
    if (!check.ok)
      return { ok: false, message: `"${thread.title}": ${formatDependsOnError(check.error)}` };
  }

  // Dependencies first; acyclic after the checks above. Ties keep call order.
  const order: PlannedBranch[] = [];
  const placed = new Set<number>();
  while (order.length < input.threads.length) {
    const before = order.length;
    for (const [index] of input.threads.entries()) {
      if (placed.has(index)) continue;
      const deps = (resolved[index] ?? []).map((id) => {
        const newIndex = placeholderIndex(id);
        return newIndex === undefined
          ? ({ kind: "id", id } as const)
          : ({ kind: "new", index: newIndex } as const);
      });
      if (deps.some((dep) => dep.kind === "new" && !placed.has(dep.index))) continue;
      order.push({ index, dependsOn: deps });
      placed.add(index);
    }
    if (order.length === before) return { ok: false, message: "dependsOnTitles form a cycle" };
  }
  return { ok: true, order };
}

export function proposeRequestId(taskId: string, index: number): string {
  return `propose:${taskId}:${index}`;
}

export type ProposeOutcome =
  | { readonly ok: true; readonly result: ProposeThreadsResult }
  | { readonly ok: false; readonly message: string };

export type ProposeThreads = (input: {
  readonly callerId: string;
  readonly taskId: string;
  readonly threads: readonly SplitThread[];
  /** Written into every created branch's run settings (Split with AI, W10.4). */
  readonly execution?: BuildExecution;
  /** Replaces every proposal's own mode (Split with AI's Default mode, W10.4). */
  readonly mode?: ThreadMode;
  /** Split with AI: create drafts only while this split still runs on its group. */
  readonly split?: SplitRef;
}) => Promise<ProposeOutcome>;

export function createProposeThreads({
  harness,
  projection,
  branches,
  context,
}: {
  harness: Harness;
  projection: ThreadProjection;
  branches: BranchService;
  context: Context;
}): ProposeThreads {
  return async ({ callerId, taskId, threads, execution, mode, split }) => {
    await projection.ready();
    const created = new Map<number, string>();
    for (const [index] of threads.entries()) {
      const found = await harness.snapshot(
        BranchRequests,
        proposeRequestId(taskId, index),
        context,
      );
      if (found !== undefined) created.set(index, found.threadId);
    }
    const group = openGroup({ groups: [...projection.forkGroups(callerId)] });
    const siblings = (group?.branchIds ?? []).flatMap((id) => {
      const row = projection.thread(id);
      return row === undefined ? [] : [{ id, title: row.doc.title, dependsOn: row.doc.dependsOn }];
    });
    const plan = planProposal({ threads, siblings, created });
    if (!plan.ok) return plan;

    for (const step of plan.order) {
      const thread = threads[step.index];
      if (thread === undefined) continue;
      const dependsOn = step.dependsOn.map((dep) =>
        dep.kind === "id" ? dep.id : (created.get(dep.index) ?? ""),
      );
      const result = await branches.addBranch({
        parentId: callerId,
        requestId: proposeRequestId(taskId, step.index),
        title: thread.title,
        brief: thread.brief,
        mode: mode ?? thread.mode,
        dependsOn,
        ...(execution === undefined ? {} : { execution }),
        ...(split === undefined ? {} : { split }),
      });
      if (result.kind !== "created" && result.kind !== "existing") {
        return { ok: false, message: `"${thread.title}": ${result.message}` };
      }
      created.set(step.index, result.threadId);
    }

    const ids = threads.map((_, index) => created.get(index) ?? "");
    const forkGroupId = projection.thread(ids[0] ?? "")?.doc.forkGroupId ?? null;
    if (forkGroupId === null) return { ok: false, message: "The branches joined no fork group" };
    return {
      ok: true,
      result: {
        forkGroupId,
        threads: threads.map((thread, index) => ({
          threadId: ids[index] ?? "",
          title: thread.title,
        })),
      },
    };
  };
}

/**
 * Pure: the plan branches of a `propose_threads` call (W12). Keys are the node's `key`, else
 * `planBranchKey(i)` in call order. Order comes from `parent` (thread-structure FR-P1), and launch
 * adds a Build parent to `dependsOn`; a build node's own `dependsOn` keys (a fan-in) become `branch`
 * dependencies. `parent`, `skills`, `runFirst`, `extensions` and `owns` (FR-I4) are kept as given.
 * A failure names the bad node.
 */
export function proposalBranches(input: {
  readonly threads: readonly AttachedThread[];
}): { ok: true; branches: PlanBranch[] } | { ok: false; message: string } {
  const branches: PlanBranch[] = input.threads.map((thread, index) => ({
    key: thread.key ?? planBranchKey(index),
    title: thread.title,
    brief: thread.brief,
    mode: thread.mode,
    dependsOn: (thread.dependsOn ?? []).map((key) => ({ kind: "branch" as const, key })),
    tags: thread.tags ?? [],
    ...(thread.parent === undefined ? {} : { parent: thread.parent }),
    ...(thread.skills === undefined ? {} : { skills: thread.skills }),
    ...(thread.runFirst === undefined ? {} : { runFirst: thread.runFirst }),
    ...(thread.extensions === undefined ? {} : { extensions: thread.extensions }),
    ...(thread.owns === undefined ? {} : { owns: thread.owns }),
    ...(thread.askUser === undefined ? {} : { askUser: thread.askUser }),
    ...(thread.accept === undefined ? {} : { accept: thread.accept }),
    ...(thread.acceptManual === undefined ? {} : { acceptManual: thread.acceptManual }),
    ...(thread.review === undefined ? {} : { review: thread.review }),
    ...(thread.model === undefined ? {} : { model: thread.model }),
    ...(thread.attached === undefined ? {} : { attached: [...thread.attached] }),
  }));
  const checked = NewPlanBranchesSchema.safeParse(branches);
  if (!checked.success) {
    const message = checked.error.issues
      .map((issue) => {
        const at = issue.path[0];
        const node = typeof at === "number" ? branches[at] : undefined;
        return node === undefined ? issue.message : `"${node.title}": ${issue.message}`;
      })
      .join("; ");
    return { ok: false, message };
  }
  return { ok: true, branches: checked.data };
}

/**
 * Pure, F48: `branches` with each `thread` parent's `title` set from `titleOf`, the server's thread
 * list, so the plan card can name the parent after it is deleted or from another project. A title
 * the model sent is replaced; one for a thread `titleOf` does not know, or an empty one, is dropped.
 */
export function withParentTitles({
  branches,
  titleOf,
}: {
  readonly branches: readonly PlanBranch[];
  readonly titleOf: (threadId: string) => string | undefined;
}): PlanBranch[] {
  return branches.map((branch) => {
    if (branch.parent?.kind !== "thread") return branch;
    const { threadId } = branch.parent;
    const title = titleOf(threadId);
    // An empty title would fail `PlanParentSchema`; store none instead.
    const parent: PlanParent =
      title === undefined || title === ""
        ? { kind: "thread", threadId }
        : { kind: "thread", threadId, title };
    return { ...branch, parent };
  });
}

/** The thread fields the structure rules read (FR-P1, FR-S2). */
export type StructureLookup = {
  readonly thread: (
    threadId: string,
  ) => { readonly doc: Pick<ThreadDoc, "kind" | "mode" | "parentId" | "title"> } | undefined;
  /** U7: every thread, so a thread parent's live children count toward the cap. */
  readonly threads?: () => readonly {
    readonly doc: Pick<ThreadDoc, "parentId" | "deletedAt" | "archived">;
  }[];
};

/** A thread's children that are not deleted or archived. */
function liveChildren(projection: StructureLookup, threadId: string): number {
  return (projection.threads?.() ?? []).filter(
    ({ doc }) => doc.parentId === threadId && doc.deletedAt === undefined && !doc.archived,
  ).length;
}

/** Longest parent walk `structureThread` takes; far past any legal tree (FR-S2). */
const MAX_STRUCTURE_WALK = 16;

/** FR-P1, FR-S2: how a live thread stands as a plan parent. Undefined for an unknown thread. */
export function structureThread(
  projection: StructureLookup,
  threadId: string,
): StructureThread | undefined {
  const doc = projection.thread(threadId)?.doc;
  if (doc === undefined) return undefined;
  let depth = 0;
  let buildChain = 0;
  let inChain = true;
  let at = doc;
  // Distance from the root HEAD, and the Build threads in a row ending here. Bounded so a corrupt
  // parent cycle cannot hang.
  while (at.kind !== "head" && depth <= MAX_STRUCTURE_WALK) {
    if (inChain && at.mode === "build") buildChain += 1;
    else inChain = false;
    if (at.parentId === null) break;
    const parent = projection.thread(at.parentId)?.doc;
    if (parent === undefined) break;
    depth += 1;
    at = parent;
  }
  return { head: doc.kind === "head", mode: doc.mode, depth, buildChain, title: doc.title };
}

/**
 * The structure errors that read live threads (a `thread` parent's mode and depth), joined into
 * one message naming each bad node; null when there are none. The rest ran in `proposalBranches`.
 * Policy rules only warn: `livePlanWarnings`.
 */
export function threadParentProblem({
  branches,
  projection,
}: {
  readonly branches: readonly PlanBranch[];
  readonly projection: StructureLookup;
}): string | null {
  if (!branches.some((branch) => branch.parent?.kind === "thread")) return null;
  const issues = planStructureIssues(branches, (threadId) =>
    structureThread(projection, threadId),
  ).filter(
    (issue) =>
      issue.severity === "error" && (issue.path[1] === "parent" || issue.path.length === 0),
  );
  if (issues.length === 0) return null;
  return issues
    .map((issue) => {
      const at = issue.path[0];
      const node = typeof at === "number" ? branches[at] : undefined;
      return node === undefined ? issue.message : `"${node.title}": ${issue.message}`;
    })
    .join("; ");
}

/**
 * W12.6: the policy rules `branches` break, read against the live threads its `thread` parents
 * name. The card lists them and Launch needs each one confirmed. Empty when the plan keeps them.
 */
export function livePlanWarnings({
  branches,
  projection,
}: {
  readonly branches: readonly PlanBranch[];
  readonly projection: StructureLookup;
}): string[] {
  return planWarnings(branches, {
    thread: (threadId) => structureThread(projection, threadId),
    children: (threadId) => liveChildren(projection, threadId),
  });
}

/**
 * U7 placement: a tree node's proposed nodes default to its own children. A node that names a
 * thread parent (another area's sub-head) or a plan node keeps it.
 */
export function underCaller(branches: readonly PlanBranch[], callerId: string): PlanBranch[] {
  return branches.map((branch) =>
    branch.parent === undefined || branch.parent.kind === "head"
      ? { ...branch, parent: { kind: "thread", threadId: callerId } }
      : branch,
  );
}

/**
 * Multi-tree Grow FR-W1: only a Grow driver's plan waits for other trees, and only for its own
 * plans that are not discarded. A pending one is fine here; `launch_plan` asks for it first.
 * Returns the failure message, or null.
 */
export function afterProblem({
  projection,
  plans,
  callerId,
  after,
}: {
  projection: Pick<ThreadProjection, "thread">;
  plans: Pick<PlanStore, "get">;
  callerId: string;
  after: readonly string[] | undefined;
}): string | null {
  if (after === undefined || after.length === 0) return null;
  const caller = projection.thread(callerId)?.doc;
  const root = caller === undefined ? undefined : projection.thread(caller.rootId)?.doc;
  if (caller?.kind === "head" || root?.system !== "improve") {
    return "Only a Grow driver's plan can use after. Inside a tree, use dependsOn.";
  }
  for (const id of after) {
    const other = plans.get(id);
    if (other === undefined || other.threadId !== callerId) {
      return `after: ${id} is not one of your plans. Use a planId from your propose_threads results.`;
    }
    if (other.state === "discarded") {
      return `after: plan ${id} was discarded. Propose without it, or ask the user to restore it.`;
    }
  }
  return null;
}

/**
 * A caller-specific check of a built plan (FR-I4: drivers validate against their project).
 * Returns the failure message, naming the bad node, or null when the plan may be written.
 */
export type ProposeCheck = (input: {
  readonly callerId: string;
  readonly branches: readonly PlanBranch[];
}) => Promise<string | null>;

export type ProposePlan = (input: {
  readonly callerId: string;
  readonly taskId: string;
  readonly toolCallId: string;
  readonly threads: readonly ProposedThread[];
  /** Multi-tree Grow FR-W1: plan ids of the caller's other plans this tree waits for. */
  readonly after?: readonly string[] | undefined;
}) => Promise<{ ok: true; result: ProposePlanResult } | { ok: false; message: string }>;

/**
 * FR-15: write a pending plan for the caller. The plan id is the call's `api.taskId`, so a rerun
 * after a crash finds the plan it wrote and writes nothing.
 */
export function createProposePlan({
  projection,
  plans,
  check,
  inUserTurn,
  blobs,
  now = Date.now,
}: {
  projection: ThreadProjection;
  plans: PlanStore;
  /** Where `attach` stores file copies. Unset: a call that attaches anything fails. */
  blobs?: BlobStore;
  /** Read per call, so it may name a feature built later (the Improve driver check). */
  check?: () => ProposeCheck | undefined;
  /** U7: true when the user's own message started `threadId`'s current run (`user-turn.ts`). */
  inUserTurn?: (threadId: string) => Promise<boolean>;
  now?: () => number;
}): ProposePlan {
  return async ({ callerId, taskId, toolCallId, threads, after }) => {
    await plans.ready();
    const planId = `plan-${taskId}`;
    let plan = plans.get(planId);
    if (plan === undefined) {
      await projection.ready();
      const caller = projection.thread(callerId);
      const waits = afterProblem({ projection, plans, callerId, after });
      if (waits !== null) return { ok: false, message: waits };
      const attached = await attachFiles({
        blobs,
        repoPath: caller && projection.thread(caller.doc.rootId)?.doc.repo?.path,
        threads,
      });
      if (!attached.ok) return attached;
      const built = proposalBranches({ threads: attached.threads });
      if (!built.ok) return built;
      const spawn = isTreeNode(projection, callerId);
      const placed = spawn ? underCaller(built.branches, callerId) : built.branches;
      const structure = threadParentProblem({ branches: placed, projection });
      if (structure !== null) return { ok: false, message: structure };
      const branches = withParentTitles({
        branches: placed,
        titleOf: (id) => projection.thread(id)?.doc.title,
      });
      const refusal = await check?.()?.({ callerId, branches });
      if (refusal !== undefined && refusal !== null) return { ok: false, message: refusal };
      const created = now();
      const warned = livePlanWarnings({ branches, projection }).length > 0;
      plan = await plans.create({
        id: planId,
        threadId: callerId,
        toolCallId,
        taskId,
        branches,
        ...(after === undefined || after.length === 0 ? {} : { after: [...new Set(after)] }),
        state: "pending",
        // U7: a spawn the user asked for launches when the spawner's turn ends, unless it breaks a
        // recommendation: then the card waits for the user to launch anyway or replan (W12.6).
        ...(spawn && !warned && (await inUserTurn?.(callerId)) === true
          ? { autoLaunch: true as const }
          : {}),
        createdAt: created,
        updatedAt: created,
      });
    }
    const warnings =
      plan.state === "pending" ? livePlanWarnings({ branches: plan.branches, projection }) : [];
    return {
      ok: true,
      result: {
        planId: plan.id,
        branches: plan.branches.map(({ key, title }) => ({ key, title })),
        ...(warnings.length === 0 ? {} : { warnings }),
      },
    };
  };
}

function parameters(): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(ProposeThreadsArgsSchema, { io: "input" });
  return rest;
}

/**
 * K9: a node's `model` size picks a model only through `config.json` `roleModels`. A size with no
 * entry silently runs the default model, so the tool result says which asked sizes have none.
 */
export function unsetTierNote(
  threads: readonly Pick<ProposedThread, "model">[],
  roleModels: RoleModels | undefined,
): string | undefined {
  const unset = [
    ...new Set(threads.flatMap(({ model }) => (model === undefined ? [] : [model]))),
  ].filter((tier) => roleModels?.[tier] === undefined);
  if (unset.length === 0) return undefined;
  const sizes = unset.map((tier) => `"${tier}"`).join(", ");
  return (
    `No model is set for size ${sizes} (config.json roleModels), so those nodes run on the ` +
    "default model."
  );
}

export function createProposeThreadsTool(
  handle: () => ProposePlan,
  roleModels: () => RoleModels | undefined = () => undefined,
): ToolRegistration {
  return defineTool({
    name: PROPOSE_THREADS_TOOL_NAME,
    description:
      "Propose child threads as a plan card the user reviews. Nothing is created until the " +
      "plan is launched. Use it to split work into parallel or dependent parts, then end your " +
      "turn. Inside a feature tree, new nodes go under you; for work in another area, set " +
      "parent to that area's sub-head. We recommend at most 4 children per node and at most " +
      `${RECOMMENDED_PLAN_BRANCHES} nodes in one plan; keep one tree's nodes in one call rather ` +
      "than splitting them across plans. A plan that breaks a recommendation is still written: " +
      "the result lists its warnings and the card waits for the user to launch anyway or replan. " +
      "Only a plan that cannot run as written (a cycle, an unknown key or parent) is refused. " +
      "When the user asked for the split in this turn and the plan has no warnings, the nodes " +
      "launch when your turn ends; otherwise the card waits for the user.",
    parameters: parameters(),
    // A rerun finds the plan it already wrote by `api.taskId`.
    replay: "safe",
    execute: async (rawArgs, api) => {
      const args = ProposeThreadsArgsSchema.safeParse(rawArgs);
      if (!args.success) {
        return { output: [{ type: "text", text: z.prettifyError(args.error) }], isError: true };
      }
      const outcome = await handle()({
        callerId: String(api.conversationId),
        taskId: String(api.taskId),
        toolCallId: api.callId,
        threads: args.data.threads,
        after: args.data.after,
      });
      if (!outcome.ok) {
        return { output: [{ type: "text", text: outcome.message }], isError: true };
      }
      const note = unsetTierNote(args.data.threads, roleModels());
      const text = proposeThreadsResultText(outcome.result.planId, outcome.result.warnings);
      return {
        output: [{ type: "text", text: note === undefined ? text : `${text}\n${note}` }],
        details: outcome.result,
      };
    },
  });
}
