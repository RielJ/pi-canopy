/**
 * Per-tree metrics from already-read turns (tree workflow M1). Pure: `collect-turns.ts` reads the
 * turns from Storage, so this file's tests need no harness.
 */
import {
  IDLE_GAPS,
  type IdleGap,
  type IdleGapMetrics,
  TURN_KINDS,
  type TreeMetrics,
  type TurnKind,
  type TurnKindMetrics,
  type UsageTotals,
} from "@pi-canopy/shared/tree-metrics/tree-metrics";

/** One model request: one assistant message and its usage. */
export type ModelRequest = {
  /** The assistant message's timestamp (epoch ms). */
  readonly at: number;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** USD. */
  readonly cost: number;
  /** The message calls `ask_user` (or `ask_user_question`). */
  readonly asksUser: boolean;
};

export type MeasuredTurn = {
  readonly kind: TurnKind;
  readonly doneClick: boolean;
  /** When the submission that started it was placed (epoch ms). */
  readonly startedAt: number;
  /** In order. */
  readonly requests: readonly ModelRequest[];
};

/** One thread's turns, in order. */
export type ThreadTurns = {
  readonly threadId: string;
  readonly turns: readonly MeasuredTurn[];
};

const MINUTE = 60_000;

export function idleGapOf(idleMs: number | undefined): IdleGap {
  if (idleMs === undefined) return "first";
  if (idleMs < MINUTE) return "under_1m";
  if (idleMs < 5 * MINUTE) return "1m_to_5m";
  if (idleMs < 60 * MINUTE) return "5m_to_60m";
  return "over_60m";
}

function emptyUsage(): UsageTotals {
  return { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
}

function addRequest(totals: UsageTotals, request: ModelRequest): void {
  totals.requests += 1;
  totals.input += request.input;
  totals.output += request.output;
  totals.cacheRead += request.cacheRead;
  totals.cacheWrite += request.cacheWrite;
  totals.cost += request.cost;
}

type GapTotals = { requests: number; promptTokens: number; cacheRead: number };
type NeedsYou = TreeMetrics["needsYou"];

/** Adds each request of `thread` to the bucket of its idle gap since the thread's previous one. */
function addIdleGaps(byGap: Map<IdleGap, GapTotals>, thread: ThreadTurns): void {
  let previousAt: number | undefined;
  for (const request of thread.turns.flatMap((turn) => turn.requests)) {
    const gap = byGap.get(
      idleGapOf(previousAt === undefined ? undefined : request.at - previousAt),
    );
    if (gap !== undefined) {
      gap.requests += 1;
      gap.promptTokens += request.input + request.cacheRead + request.cacheWrite;
      gap.cacheRead += request.cacheRead;
    }
    previousAt = request.at;
  }
}

/** A turn that ended on `ask_user` waits until the thread's next turn starts; open without one. */
function addNeedsYou(needsYou: NeedsYou, thread: ThreadTurns): void {
  for (const [index, turn] of thread.turns.entries()) {
    const last = turn.requests.at(-1);
    if (last?.asksUser !== true) continue;
    needsYou.stops += 1;
    const next = thread.turns[index + 1];
    if (next === undefined) {
      needsYou.open += 1;
      continue;
    }
    const wait = Math.max(0, next.startedAt - last.at);
    needsYou.totalWaitMs += wait;
    needsYou.maxWaitMs = Math.max(needsYou.maxWaitMs, wait);
  }
}

/** First turn start and last request (or turn start) across the tree; null with no turns. */
function spanOf(threads: readonly ThreadTurns[]): {
  startedAt: number | null;
  endedAt: number | null;
} {
  const turns = threads.flatMap((thread) => thread.turns);
  if (turns.length === 0) return { startedAt: null, endedAt: null };
  const starts = turns.map((turn) => turn.startedAt);
  const ends = turns.flatMap((turn) => [turn.startedAt, ...turn.requests.map((r) => r.at)]);
  return { startedAt: Math.min(...starts), endedAt: Math.max(...ends) };
}

export function aggregateTreeMetrics(input: {
  readonly rootId: string;
  readonly title: string;
  readonly threads: readonly ThreadTurns[];
}): TreeMetrics {
  const total = { ...emptyUsage(), turns: 0 };
  const byKind = new Map<TurnKind, { turns: number; usage: UsageTotals }>();
  const byGap = new Map<IdleGap, GapTotals>(
    IDLE_GAPS.map((gap) => [gap, { requests: 0, promptTokens: 0, cacheRead: 0 }]),
  );
  const needsYou: NeedsYou = { stops: 0, open: 0, totalWaitMs: 0, maxWaitMs: 0 };
  let doneClicks = 0;

  for (const thread of input.threads) {
    for (const turn of thread.turns) {
      total.turns += 1;
      if (turn.doneClick) doneClicks += 1;
      const kind = byKind.get(turn.kind) ?? { turns: 0, usage: emptyUsage() };
      kind.turns += 1;
      byKind.set(turn.kind, kind);
      for (const request of turn.requests) {
        addRequest(total, request);
        addRequest(kind.usage, request);
      }
    }
    addIdleGaps(byGap, thread);
    addNeedsYou(needsYou, thread);
  }
  const { startedAt, endedAt } = spanOf(input.threads);

  const kinds: TurnKindMetrics[] = TURN_KINDS.flatMap((kind) => {
    const found = byKind.get(kind);
    return found === undefined ? [] : [{ kind, turns: found.turns, usage: found.usage }];
  });
  const cacheByIdleGap: IdleGapMetrics[] = IDLE_GAPS.map((gap) => {
    const found = byGap.get(gap) ?? { requests: 0, promptTokens: 0, cacheRead: 0 };
    return {
      gap,
      ...found,
      hitRatio: found.promptTokens === 0 ? null : found.cacheRead / found.promptTokens,
    };
  });

  return {
    rootId: input.rootId,
    title: input.title,
    threads: input.threads.length,
    total,
    byKind: kinds,
    cacheByIdleGap,
    doneClicks,
    needsYou,
    startedAt,
    endedAt,
    wallMs: startedAt === null || endedAt === null ? null : endedAt - startedAt,
  };
}
