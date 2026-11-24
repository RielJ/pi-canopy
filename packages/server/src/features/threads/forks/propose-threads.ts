/**
 * `propose_threads({ threads })` (spec FR-15): the calling thread's agent proposes DRAFT branches;
 * they join the caller's open fork group (one is created when none is open, as Add branch does).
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
  PROPOSE_THREADS_TOOL_NAME,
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
import type { BuildExecution } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { z } from "zod";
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

function parameters(): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(ProposeThreadsArgsSchema, { io: "input" });
  return rest;
}

export function createProposeThreadsTool(handle: () => ProposeThreads): ToolRegistration {
  return defineTool({
    name: PROPOSE_THREADS_TOOL_NAME,
    description:
      "Propose branches of this thread: DRAFT threads in its open fork group that the user can " +
      "start. Use it to split work into parallel or dependent parts.",
    parameters: parameters(),
    // A rerun finds the branches it already created by `api.taskId` (`propose:<taskId>:<i>`).
    replay: "safe",
    execute: async (rawArgs, api) => {
      const args = ProposeThreadsArgsSchema.safeParse(rawArgs);
      if (!args.success) {
        return { output: [{ type: "text", text: z.prettifyError(args.error) }], isError: true };
      }
      const outcome = await handle()({
        callerId: String(api.conversationId),
        taskId: String(api.taskId),
        threads: args.data.threads,
      });
      if (!outcome.ok) {
        return { output: [{ type: "text", text: outcome.message }], isError: true };
      }
      const lines = outcome.result.threads.map((t) => `- ${t.threadId}: ${t.title}`);
      return {
        output: [{ type: "text", text: ["Created DRAFT branches:", ...lines].join("\n") }],
        details: outcome.result,
      };
    },
  });
}
