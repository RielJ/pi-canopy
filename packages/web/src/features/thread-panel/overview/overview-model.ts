import { formatTokens } from "@/features/chat/transcript/transcript-model";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import type { ThreadContext, ToolCallCount } from "@pi-canopy/shared/tree-metrics/thread-stats";
import type { UsageTotals } from "@pi-canopy/shared/tree-metrics/tree-metrics";

/** What the Context bar shows (SP-5). */
export interface ContextBar {
  /** 0–100, rounded; null when the model's window is unknown. */
  readonly percent: number | null;
  /** "124k of 200k", or "124k" without a window. */
  readonly label: string;
  /** The prompt is past the point where Durable starts an automatic compaction. */
  readonly compactionSoon: boolean;
}

export function contextBar(context: ThreadContext): ContextBar {
  const { tokens, window, compactAt } = context;
  return {
    percent: window === null ? null : Math.min(100, Math.round((tokens / window) * 100)),
    label:
      window === null ? formatTokens(tokens) : `${formatTokens(tokens)} of ${formatTokens(window)}`,
    compactionSoon: compactAt !== null && tokens >= compactAt,
  };
}

/** Cache read over everything sent as input, 0–100 rounded; null before any input (SP-6). */
export function cacheHitPercent(usage: UsageTotals): number | null {
  const sent = usage.input + usage.cacheRead + usage.cacheWrite;
  return sent === 0 ? null : Math.round((usage.cacheRead / sent) * 100);
}

/** Every call, summed. */
export function totalCalls(counts: readonly ToolCallCount[]): number {
  return counts.reduce((sum, each) => sum + each.count, 0);
}

/** How a seed (tracker task) relates to a thread. */
export type SeedLink = "working" | "worked" | "filed";

export interface LinkedSeed {
  readonly task: TaskRow;
  readonly link: SeedLink;
}

const LINK_ORDER = { working: 0, worked: 1, filed: 2 } as const satisfies Record<SeedLink, number>;

/**
 * The seeds `threadId` is linked to: the one it is working on (`takenBy`), ones it took before
 * (`threads`), and ones its agent filed (`filedBy`). A seed appears once, under its closest link,
 * in that order; within a link, newest change first.
 */
export function linkedSeeds(tasks: readonly TaskRow[], threadId: string): LinkedSeed[] {
  const linked: LinkedSeed[] = [];
  for (const task of tasks) {
    const link = seedLink(task, threadId);
    if (link !== undefined) linked.push({ task, link });
  }
  return linked.sort(
    (a, b) => LINK_ORDER[a.link] - LINK_ORDER[b.link] || b.task.updatedAt - a.task.updatedAt,
  );
}

function seedLink(task: TaskRow, threadId: string): SeedLink | undefined {
  if (task.takenBy === threadId) return "working";
  if (task.threads.includes(threadId)) return "worked";
  if (task.filedBy.kind === "thread" && task.filedBy.threadId === threadId) return "filed";
  return undefined;
}
