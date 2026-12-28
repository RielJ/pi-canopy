import { formatTokens } from "@/features/chat/transcript/transcript-model";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import type {
  ContextGauge,
  ToolCallCount,
  UsageTotalsView,
} from "@pi-canopy/shared/side-panel/side-panel";

/** What the Context readout shows (SP-5): token counts already formatted ("86.4k"). */
export interface ContextBar {
  /** 0–100, rounded; null when the model's window is unknown. */
  readonly percent: number | null;
  readonly tokens: string;
  /** The model's window; null when unknown. */
  readonly window: string | null;
  /** Where on the bar compaction starts, 0–100; null without a window or a compaction point. */
  readonly compactMarker: number | null;
  /** The prompt size at which Durable starts an automatic compaction; null when unknown. */
  readonly compactAt: string | null;
  /** Tokens left before compaction; null when unknown or already past it. */
  readonly untilCompaction: string | null;
  /** The prompt is past the point where Durable starts an automatic compaction. */
  readonly compactionSoon: boolean;
}

/**
 * Tokens with one decimal up to the millions ("86.4k", "147.2k", "1.2M"): the Readout's numbers are
 * read side by side, so "86k of 200k" next to "61k left" hides the 0.4k that tells them apart.
 */
export function formatReadout(value: number): string {
  if (value < 9950) return formatTokens(value);
  if (value < 999_950) return `${trimZero((value / 1000).toFixed(1))}k`;
  return `${trimZero((value / 1_000_000).toFixed(1))}M`;
}

function trimZero(fixed: string): string {
  return fixed.endsWith(".0") ? fixed.slice(0, -2) : fixed;
}

export function contextBar(context: ContextGauge): ContextBar {
  const { tokens, window, compactAt } = context;
  const compactionSoon = compactAt !== null && tokens >= compactAt;
  return {
    percent: window === null ? null : Math.min(100, Math.round((tokens / window) * 100)),
    tokens: formatReadout(tokens),
    window: window === null ? null : formatReadout(window),
    compactMarker:
      window === null || compactAt === null
        ? null
        : Math.min(100, Math.round((compactAt / window) * 100)),
    compactAt: compactAt === null ? null : formatReadout(compactAt),
    untilCompaction:
      compactAt === null || compactionSoon ? null : formatReadout(compactAt - tokens),
    compactionSoon,
  };
}

/** One part of the input tokens sent: read from cache, written to cache, or sent uncached. */
export interface PromptPart {
  readonly kind: "cacheRead" | "cacheWrite" | "input";
  readonly tokens: number;
  /** Share of everything sent, 0–100 unrounded, for the bar's segment widths. */
  readonly percent: number;
}

/** The Usage bar's segments (SP-6), largest kind first; empty before any input was sent. */
export function promptMix(usage: UsageTotalsView): readonly PromptPart[] {
  const { input, cacheRead, cacheWrite } = usage;
  const sent = input + (cacheRead ?? 0) + (cacheWrite ?? 0);
  if (sent === 0) return [];
  const parts: readonly Pick<PromptPart, "kind" | "tokens">[] = [
    ...(cacheRead === null ? [] : [{ kind: "cacheRead" as const, tokens: cacheRead }]),
    ...(cacheWrite === null ? [] : [{ kind: "cacheWrite" as const, tokens: cacheWrite }]),
    { kind: "input", tokens: input },
  ];
  return parts.map((part) => ({ ...part, percent: (part.tokens / sent) * 100 }));
}

/** An `owns` glob shortened for the panel; the full glob goes in the tooltip. */
export interface ShortOwn {
  /** The workspace package the glob is in ("web"), or null outside `packages/`. */
  readonly package: string | null;
  /** The glob without `packages/<pkg>/src/` and `features/`. */
  readonly short: string;
  /** The glob has a wildcard or ends in a folder, so it names more than one file. */
  readonly folder: boolean;
}

export function shortOwn(glob: string): ShortOwn {
  const match = /^packages\/([^/]+)\/(?:src\/)?(?:features\/)?(.+)$/.exec(glob);
  const pkg = match?.[1] ?? null;
  const short = match?.[2] ?? glob;
  return { package: pkg, short, folder: /[*?]|\/$/.test(short) };
}

/**
 * Cache read over everything sent as input, 0–100 rounded; null before any input, or when the
 * harness reports no cache reads (SP-6).
 */
export function cacheHitPercent(usage: UsageTotalsView): number | null {
  if (usage.cacheRead === null) return null;
  const sent = usage.input + usage.cacheRead + (usage.cacheWrite ?? 0);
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
 * The seeds `threadId` is linked to: the open one it holds (`takenBy`), ones it finished or
 * took before (`threads`), and ones its agent filed (`filedBy`). A seed appears once, under its closest link,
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
  if (task.takenBy === threadId) return task.closed === null ? "working" : "worked";
  if (task.threads.includes(threadId)) return "worked";
  if (task.filedBy.kind === "thread" && task.filedBy.threadId === threadId) return "filed";
  return undefined;
}
