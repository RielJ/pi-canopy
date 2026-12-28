/**
 * A tree's metrics from its nodes' saved transcripts and its cards. Pure. A number no harness
 * reported is null, never zero (US-2).
 */
import {
  IDLE_GAPS,
  type IdleGap,
  type NullableUsage,
  TURN_KINDS,
  type TreeMetricsView,
  type TurnKind,
} from "@pi-canopy/shared/metrics/tree-metrics";
import type { UsageView } from "@pi-canopy/shared/usage";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import type { StoredCard } from "../cards/card-store";
import { sum } from "../side-panel/node-overview";
import type { TreeCounts } from "./tree-counts";
import { turnKindOf } from "./turn-kind";

/** One model request. */
type Request = { readonly at: number | undefined; readonly usage: UsageView | undefined };

type Turn = {
  readonly kind: TurnKind;
  readonly startedAt: number | undefined;
  readonly requests: Request[];
  readonly usages: UsageView[];
};

export type MeasuredThread = {
  readonly entries: readonly TranscriptEntry[];
  /** The parent's entries. A fork's session starts with a copy of them. */
  readonly parentEntries: readonly TranscriptEntry[];
  readonly canopyRequests: ReadonlyMap<string, string>;
};

const atOf = (entry: TranscriptEntry): number | undefined =>
  entry.kind === "user" || entry.kind === "assistant" ? entry.at : undefined;

/** The thread's own entries: what its session shares with the parent's was spent there. */
function ownEntries({ entries, parentEntries }: MeasuredThread): readonly TranscriptEntry[] {
  const first = entries.findIndex((entry, index) => {
    const other = parentEntries[index];
    return other?.kind !== entry.kind || other.key !== entry.key || atOf(other) !== atOf(entry);
  });
  return first === -1 ? [] : entries.slice(first);
}

/** A turn is a user message with a reply after it, as in the Overview tab. */
function turnsOf(thread: MeasuredThread): Turn[] {
  const turns: Turn[] = [];
  let current: Turn | undefined;
  for (const entry of ownEntries(thread)) {
    if (entry.kind === "user") {
      current = {
        kind: turnKindOf(thread.canopyRequests.get(entry.key)),
        startedAt: entry.at,
        requests: [],
        usages: [],
      };
    } else if (entry.kind === "assistant") {
      // A fork can start in the middle of a turn.
      current ??= { kind: "user", startedAt: entry.at, requests: [], usages: [] };
      if (current.requests.length === 0) turns.push(current);
      current.requests.push({ at: entry.at, usage: entry.usage });
    } else if (entry.kind === "usage") {
      current?.usages.push(entry.usage);
    }
  }
  return turns;
}

function usageOf(turns: readonly Turn[]): NullableUsage {
  const usages = turns.flatMap((turn) => turn.usages);
  const total = (pick: (usage: UsageView) => number | null): number | null =>
    usages.length === 0 ? null : sum(usages.map(pick));
  return {
    requests: turns.reduce((count, { requests }) => count + requests.length, 0),
    input: total(({ input }) => input),
    output: total(({ output }) => output),
    cacheRead: total(({ cacheRead }) => cacheRead),
    cacheWrite: total(({ cacheWrite }) => cacheWrite),
    // No harness reports it.
    cost: null,
  };
}

const MINUTE = 60_000;

function idleGapOf(idleMs: number | undefined): IdleGap {
  if (idleMs === undefined) return "first";
  if (idleMs < MINUTE) return "under_1m";
  if (idleMs < 5 * MINUTE) return "1m_to_5m";
  if (idleMs < 60 * MINUTE) return "5m_to_60m";
  return "over_60m";
}

/** How much of the prompt the provider's cache held, by the time since the thread's last request. */
function cacheByIdleGap(threads: readonly Turn[][]): TreeMetricsView["cacheByIdleGap"] {
  const byGap = new Map<IdleGap, Request[]>(IDLE_GAPS.map((gap) => [gap, []]));
  for (const turns of threads) {
    let previousAt: number | undefined;
    for (const request of turns.flatMap(({ requests }) => requests)) {
      // Without a time its gap is unknown.
      if (request.at === undefined) continue;
      const idle = previousAt === undefined ? undefined : request.at - previousAt;
      byGap.get(idleGapOf(idle))?.push(request);
      previousAt = request.at;
    }
  }
  return [...byGap].map(([gap, requests]) => {
    const usages = requests.flatMap(({ usage }) => (usage === undefined ? [] : [usage]));
    const cacheRead = usages.length === 0 ? null : sum(usages.map((usage) => usage.cacheRead));
    // A harness that does not report cache writes counts them as input.
    const promptTokens =
      cacheRead === null
        ? null
        : usages.reduce((all, usage) => all + usage.input + (usage.cacheWrite ?? 0), cacheRead);
    return {
      gap,
      requests: requests.length,
      promptTokens,
      cacheRead,
      hitRatio:
        cacheRead === null || promptTokens === null || promptTokens === 0
          ? null
          : cacheRead / promptTokens,
    };
  });
}

/** The cards of one `ask_user` call are one stop, which ends with the last answer. */
function needsYouOf(cards: readonly StoredCard[]): TreeMetricsView["needsYou"] {
  const stops = new Map<string, StoredCard[]>();
  for (const stored of cards) {
    const { purpose, card } = stored;
    const stop = purpose.kind === "askUser" ? `call:${purpose.callKey}` : `card:${card.id}`;
    stops.set(stop, [...(stops.get(stop) ?? []), stored]);
  }
  let open = 0;
  const waits: number[] = [];
  for (const stop of stops.values()) {
    if (stop.some(({ state }) => state.kind === "open")) {
      open += 1;
      continue;
    }
    const answers = stop.flatMap(({ state }) => (state.kind === "answered" ? [state.at] : []));
    if (answers.length === 0) continue;
    const from = Math.min(...stop.map(({ createdAt }) => createdAt));
    waits.push(Math.max(0, Math.max(...answers) - from));
  }
  return {
    stops: stops.size,
    open,
    totalWaitMs: waits.reduce((all, wait) => all + wait, 0),
    maxWaitMs: Math.max(0, ...waits),
  };
}

/** Every token the provider read or wrote. A harness without cache writes counts them as input. */
function tokensOf(usage: NullableUsage | null): number | null {
  return usage === null
    ? null
    : sum([usage.input, usage.output, usage.cacheRead, usage.cacheWrite ?? 0]);
}

export function treeMetrics({
  rootId,
  title,
  threads,
  cards,
  counts,
}: Pick<TreeMetricsView, "rootId" | "title"> & {
  readonly threads: readonly MeasuredThread[];
  readonly cards: readonly StoredCard[];
  readonly counts: TreeCounts;
}): TreeMetricsView {
  const measured = threads.map(turnsOf);
  const turns = measured.flat();
  const times = turns
    .flatMap(({ startedAt, requests }) => [startedAt, ...requests.map(({ at }) => at)])
    .filter((at) => at !== undefined);
  const total = turns.length === 0 ? null : { ...usageOf(turns), turns: turns.length };
  const tokens = tokensOf(total);
  return {
    rootId,
    title,
    threads: threads.length,
    total,
    byKind: TURN_KINDS.flatMap((kind) => {
      const found = turns.filter((turn) => turn.kind === kind);
      return found.length === 0 ? [] : [{ kind, turns: found.length, usage: usageOf(found) }];
    }),
    cacheByIdleGap: cacheByIdleGap(measured),
    needsYou: needsYouOf(cards),
    ...counts,
    tokensPerMergedNode:
      tokens === null || counts.mergedNodes === 0 ? null : tokens / counts.mergedNodes,
    startedAt: times.length === 0 ? null : times.reduce((a, b) => Math.min(a, b)),
    endedAt: times.length === 0 ? null : times.reduce((a, b) => Math.max(a, b)),
  };
}
