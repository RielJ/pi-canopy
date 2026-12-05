/**
 * One thread's stats for the chat side panel (SP-5 to SP-8, SP-10), from its own entries and
 * submissions as `collect-turns.ts` reads them.
 */
import type { Context } from "@earendil-works/chord/context";
import type { DocumentReader, Storage } from "@earendil-works/pi-durable";
import type { ThreadStats, ToolCallCount } from "@pi-canopy/shared/tree-metrics/thread-stats";
import { z } from "zod";
import { planBranchOf } from "@/features/plans/plan-docs";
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
  content: z.array(z.object({ type: z.string(), name: z.string().optional() })),
  usage: z.object({
    input: z.number(),
    output: z.number(),
    cacheRead: z.number(),
    cacheWrite: z.number(),
    cost: z.object({ total: z.number() }),
  }),
});

function sortedCounts(counts: ReadonlyMap<string, number>): ToolCallCount[] {
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .toSorted((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Pure: the stats of one thread. `entries` and `submissions` are its own, in id order. */
export function threadStatsOf(input: {
  readonly threadId: string;
  readonly mode: "discuss" | "build";
  readonly submissions: readonly TurnSubmission[];
  readonly entries: readonly TurnEntry[];
  readonly owns: readonly string[] | undefined;
}): ThreadStats {
  const usage = { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const tools = new Map<string, number>();
  let context: ThreadStats["context"] = null;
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
      if (tokens > 0) context = { tokens, provider, model };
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
    context,
    usage,
    toolCalls: sortedCounts(tools),
    turns: turns.length,
    workingMs,
    lastRunAt,
    owns: input.owns === undefined || input.owns.length === 0 ? null : [...input.owns],
  };
}

/** Reads one thread's entries, submissions and plan node, then {@link threadStatsOf}. */
export async function collectThreadStats(input: {
  readonly storage: Storage;
  readonly read: DocumentReader;
  readonly thread: Pick<ProjectedThread, "id" | "conversationId" | "doc">;
  readonly context: Context;
}): Promise<ThreadStats> {
  const { storage, read, thread, context } = input;
  const { conversationId } = thread;
  const [submissions, entries, branch] = await Promise.all([
    readSubmissions(storage, conversationId, context),
    readOwnEntries(storage, conversationId, context),
    planBranchOf(read, { threadId: thread.id, thread: thread.doc }, context),
  ]);
  return threadStatsOf({
    threadId: thread.id,
    mode: thread.doc.mode,
    submissions,
    entries,
    owns: branch?.owns,
  });
}
