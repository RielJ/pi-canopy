/**
 * One thread's stats for the chat side panel (SP-5 to SP-8, SP-10), from its own entries and
 * submissions as `collect-turns.ts` reads them.
 */
import type { Context } from "@earendil-works/chord/context";
import { compactionPolicyFor, type ModelConfig } from "@/features/models/model-config";
import type { DocumentReader, Storage } from "@earendil-works/pi-durable";
import type {
  ThreadAccess,
  ThreadSkillsView,
  ThreadStats,
  ToolCallCount,
} from "@pi-canopy/shared/tree-metrics/thread-stats";
import { z } from "zod";
import {
  TODO_WRITE_TOOL_NAME,
  TodoWriteArgsSchema,
  type TodoItem,
} from "@pi-canopy/shared/todos/todo";
import { planBranchOf } from "@/features/plans/plan-docs";
import { ownsWithGranted } from "@pi-canopy/shared/threads/plan-structure";
import type { ProjectedThread } from "@/features/threads/views/projection";
import {
  buildThreadTurns,
  readOwnEntries,
  readSubmissions,
  type TurnEntry,
  type TurnSubmission,
} from "./collect-turns";

const AssistantSchema = z.object({
  role: z.literal("assistant"),
  provider: z.string(),
  model: z.string(),
  content: z.array(
    z.object({ type: z.string(), name: z.string().optional(), arguments: z.unknown().optional() }),
  ),
  usage: z.object({
    input: z.number(),
    output: z.number(),
    cacheRead: z.number(),
    cacheWrite: z.number(),
    cost: z.object({ total: z.number() }),
  }),
});

const ReadArgsSchema = z.object({ path: z.string() });

/** The read tool's `path` arguments in `entries`, in order (SP-11 "Read during run"). */
export function readPathsOf(entries: readonly TurnEntry[]): string[] {
  const paths: string[] = [];
  for (const entry of entries) {
    for (const message of entry.model ?? []) {
      const parsed = AssistantSchema.safeParse(message);
      if (!parsed.success) continue;
      for (const part of parsed.data.content) {
        if (part.type !== "toolCall" || part.name !== "read") continue;
        const args = ReadArgsSchema.safeParse(part.arguments);
        if (args.success) paths.push(args.data.path);
      }
    }
  }
  return paths;
}

/**
 * Pure: the list of the latest `todo_write` call whose arguments are valid, or null. The tool's
 * only failure is invalid arguments, so that call's list is the one it saved.
 */
export function latestTodosOf(entries: readonly TurnEntry[]): TodoItem[] | null {
  let todos: TodoItem[] | null = null;
  for (const entry of entries) {
    for (const message of entry.model ?? []) {
      const parsed = AssistantSchema.safeParse(message);
      if (!parsed.success) continue;
      for (const part of parsed.data.content) {
        if (part.type !== "toolCall" || part.name !== TODO_WRITE_TOOL_NAME) continue;
        const args = TodoWriteArgsSchema.safeParse(part.arguments);
        if (args.success) todos = args.data.items;
      }
    }
  }
  return todos;
}

function sortedCounts(counts: ReadonlyMap<string, number>): ToolCallCount[] {
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .toSorted((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * Pure: the stats of one thread from its history. `entries` and `submissions` are its own, in id
 * order. `access` comes from the runs feature; {@link collectThreadStats} adds it.
 */
export function threadStatsOf(input: {
  readonly threadId: string;
  readonly mode: "discuss" | "build";
  readonly submissions: readonly TurnSubmission[];
  readonly entries: readonly TurnEntry[];
  readonly owns: readonly string[] | undefined;
  /** The window and compaction point of a model; see {@link ModelLimitsOf}. */
  readonly limitsOf: ModelLimitsOf;
  readonly skills: ThreadSkillsView;
}): Omit<ThreadStats, "access"> {
  const usage = { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const tools = new Map<string, number>();
  let last: { tokens: number; provider: string; model: string } | undefined;
  for (const entry of input.entries) {
    for (const message of entry.model ?? []) {
      const parsed = AssistantSchema.safeParse(message);
      if (!parsed.success) continue;
      const { usage: used, content, provider, model } = parsed.data;
      usage.requests += 1;
      usage.input += used.input;
      usage.output += used.output;
      usage.cacheRead += used.cacheRead;
      usage.cacheWrite += used.cacheWrite;
      usage.cost += used.cost.total;
      for (const part of content) {
        if (part.type !== "toolCall" || part.name === undefined) continue;
        tools.set(part.name, (tools.get(part.name) ?? 0) + 1);
      }
      const tokens = used.input + used.output + used.cacheRead + used.cacheWrite;
      // An aborted or failed request reports no usage; it says nothing about the prompt size.
      if (tokens > 0) last = { tokens, provider, model };
    }
  }

  const { turns } = buildThreadTurns({
    threadId: input.threadId,
    head: false,
    mode: input.mode,
    submissions: input.submissions,
    entries: input.entries,
  });
  let workingMs = 0;
  let lastRunAt: number | null = null;
  for (const turn of turns) {
    const last = turn.requests.at(-1)?.at ?? turn.startedAt;
    workingMs += Math.max(0, last - turn.startedAt);
    lastRunAt = Math.max(lastRunAt ?? last, last);
  }

  return {
    context: last === undefined ? null : { ...last, ...input.limitsOf(last) },
    usage,
    toolCalls: sortedCounts(tools),
    turns: turns.length,
    workingMs,
    lastRunAt,
    owns: input.owns === undefined || input.owns.length === 0 ? null : [...input.owns],
    skills: input.skills,
    todos: latestTodosOf(input.entries),
  };
}

/** A model's capped context window and where Durable starts compacting it; null when unknown. */
export type ModelLimitsOf = (model: { provider: string; model: string }) => {
  window: number | null;
  compactAt: number | null;
};

/**
 * {@link ModelLimitsOf} from the capped `Models` and the harness compaction settings. Durable starts
 * a (background) compaction at window − reserveTokens − backgroundTokens (pi-durable 1.6.0
 * `harness/generation.js`, thresholdCompaction).
 */
export function modelLimitsFrom(input: {
  /** Capped `Models`; only the window is read. */
  readonly models: {
    getModel(provider: string, id: string): { readonly contextWindow?: number } | undefined;
  };
  readonly modelConfig: Pick<ModelConfig, "compaction">;
}): ModelLimitsOf {
  return ({ provider, model }) => {
    const window = input.models.getModel(provider, model)?.contextWindow ?? null;
    if (window === null) return { window, compactAt: null };
    const policy = compactionPolicyFor({
      config: input.modelConfig,
      model: { provider, id: model },
    });
    if (!policy.enabled) return { window, compactAt: null };
    return {
      window,
      compactAt: Math.max(0, window - policy.reserveTokens - policy.backgroundTokens),
    };
  };
}

/** A thread's skills from its doc and the read tool's paths; the skills feature provides it. */
export type ThreadSkillsOf = (input: {
  readonly thread: ProjectedThread["doc"];
  readonly readPaths: readonly string[];
}) => Promise<ThreadSkillsView>;

export const NO_SKILLS: ThreadSkillsView = { picked: [], read: [], missing: [] };

/** What a thread's agent may run; the runs feature provides it. */
export type ThreadAccessOf = (threadId: string) => Promise<ThreadAccess>;

export const NO_ACCESS: ThreadAccess = { kind: "none" };

/**
 * Reads one thread's entries, submissions, plan node and access, then {@link threadStatsOf}.
 */
export async function collectThreadStats(input: {
  readonly storage: Storage;
  readonly read: DocumentReader;
  readonly thread: Pick<ProjectedThread, "id" | "conversationId" | "doc">;
  readonly limitsOf: ModelLimitsOf;
  readonly skillsOf: ThreadSkillsOf;
  readonly accessOf: ThreadAccessOf;
  readonly context: Context;
}): Promise<ThreadStats> {
  const { storage, read, thread, limitsOf, skillsOf, accessOf, context } = input;
  const { conversationId } = thread;
  const [submissions, entries, branch, access] = await Promise.all([
    readSubmissions(storage, conversationId, context),
    readOwnEntries(storage, conversationId, context),
    planBranchOf(read, { threadId: thread.id, thread: thread.doc }, context),
    accessOf(thread.id),
  ]);
  const skills = await skillsOf({ thread: thread.doc, readPaths: readPathsOf(entries) });
  const stats = threadStatsOf({
    threadId: thread.id,
    mode: thread.doc.mode,
    submissions,
    entries,
    owns: ownsWithGranted({ planned: branch?.owns, granted: thread.doc.ownsGranted }),
    limitsOf,
    skills,
  });
  return { ...stats, access };
}
