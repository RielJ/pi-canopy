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
  PROPOSE_THREADS_RESULT_TEXT,
  PROPOSE_THREADS_TOOL_NAME,
  type ProposePlanResult,
  type ProposedThread,
  ProposeThreadsArgsSchema,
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
  type PlanBranch,
  PlanBranchesSchema,
  planBranchKey,
  type PlanDependency,
  type PlanParent,
} from "@pi-canopy/shared/threads/plan";
import type { BuildExecution } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { z } from "zod";
import type { PlanStore } from "@/features/plans/plan-store";
import type { BranchService } from "./branches";
import { openGroup, type SplitRef } from "./fork-groups";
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
  readonly threads: readonly ProposedThread[];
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
  readonly threads: readonly ProposedThread[];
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
 * `planBranchKey(i)` in call order. A `dependsOnTitles` title names a branch of the call (a `branch`
 * dependency) or a branch of the caller's open fork group (a `thread` dependency). `parent`,
 * `skills`, `runFirst` and `extensions` (FR-I4) are kept as given. A failure names the bad node.
 */
export function proposalBranches(input: {
  readonly threads: readonly ProposedThread[];
  readonly siblings: readonly ExistingSibling[];
}): { ok: true; branches: PlanBranch[] } | { ok: false; message: string } {
  const keyOf = (thread: ProposedThread, index: number) => thread.key ?? planBranchKey(index);
  const keys = new Set(input.threads.map(keyOf));
  const titled = [
    ...input.siblings.map(({ id, title }) => ({ id, title })),
    ...input.threads.map((thread, index) => ({ id: keyOf(thread, index), title: thread.title })),
  ];
  const branches: PlanBranch[] = [];
  for (const [index, thread] of input.threads.entries()) {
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
    branches.push({
      key: keyOf(thread, index),
      title: thread.title,
      brief: thread.brief,
      mode: thread.mode,
      dependsOn: result.ids.map((id): PlanDependency =>
        keys.has(id) ? { kind: "branch", key: id } : { kind: "thread", threadId: id },
      ),
      tags: thread.tags ?? [],
      ...(thread.parent === undefined ? {} : { parent: thread.parent }),
      ...(thread.skills === undefined ? {} : { skills: thread.skills }),
      ...(thread.runFirst === undefined ? {} : { runFirst: thread.runFirst }),
      ...(thread.extensions === undefined ? {} : { extensions: thread.extensions }),
    });
  }
  const checked = PlanBranchesSchema.safeParse(branches);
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
}) => Promise<{ ok: true; result: ProposePlanResult } | { ok: false; message: string }>;

/**
 * FR-15: write a pending plan for the caller. The plan id is the call's `api.taskId`, so a rerun
 * after a crash finds the plan it wrote and writes nothing.
 */
export function createProposePlan({
  projection,
  plans,
  check,
  now = Date.now,
}: {
  projection: ThreadProjection;
  plans: PlanStore;
  /** Read per call, so it may name a feature built later (the Improve driver check). */
  check?: () => ProposeCheck | undefined;
  now?: () => number;
}): ProposePlan {
  return async ({ callerId, taskId, toolCallId, threads }) => {
    await plans.ready();
    const planId = `plan-${taskId}`;
    let plan = plans.get(planId);
    if (plan === undefined) {
      await projection.ready();
      const group = openGroup({ groups: [...projection.forkGroups(callerId)] });
      const siblings = (group?.branchIds ?? []).flatMap((id) => {
        const row = projection.thread(id);
        return row === undefined || row.doc.deletedAt !== undefined
          ? []
          : [{ id, title: row.doc.title, dependsOn: row.doc.dependsOn }];
      });
      const built = proposalBranches({ threads, siblings });
      if (!built.ok) return built;
      const branches = withParentTitles({
        branches: built.branches,
        titleOf: (id) => projection.thread(id)?.doc.title,
      });
      const refusal = await check?.()?.({ callerId, branches });
      if (refusal !== undefined && refusal !== null) return { ok: false, message: refusal };
      const created = now();
      plan = await plans.create({
        id: planId,
        threadId: callerId,
        toolCallId,
        taskId,
        branches,
        state: "pending",
        createdAt: created,
        updatedAt: created,
      });
    }
    return {
      ok: true,
      result: {
        planId: plan.id,
        branches: plan.branches.map(({ key, title }) => ({ key, title })),
      },
    };
  };
}

function parameters(): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(ProposeThreadsArgsSchema, { io: "input" });
  return rest;
}

export function createProposeThreadsTool(handle: () => ProposePlan): ToolRegistration {
  return defineTool({
    name: PROPOSE_THREADS_TOOL_NAME,
    description:
      "Propose branches of this thread as a plan the user reviews. No thread is created until " +
      "the user presses Launch. Use it to split work into parallel or dependent parts, then end " +
      "your turn.",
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
      });
      if (!outcome.ok) {
        return { output: [{ type: "text", text: outcome.message }], isError: true };
      }
      return {
        output: [{ type: "text", text: PROPOSE_THREADS_RESULT_TEXT }],
        details: outcome.result,
      };
    },
  });
}
