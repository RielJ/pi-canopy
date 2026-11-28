import { describe, expect, it } from "vitest";
import {
  type MeasuredTurn,
  type ModelRequest,
  aggregateTreeMetrics,
  idleGapOf,
} from "./tree-metrics";

const MIN = 60_000;
const T0 = 1_795_574_536_498;

function request(at: number, change: Partial<ModelRequest> = {}): ModelRequest {
  return {
    at,
    input: 10,
    output: 100,
    cacheRead: 0,
    cacheWrite: 1000,
    cost: 0.25,
    asksUser: false,
    ...change,
  };
}

function turn(
  kind: MeasuredTurn["kind"],
  startedAt: number,
  requests: readonly ModelRequest[],
  doneClick = false,
): MeasuredTurn {
  return { kind, doneClick, startedAt, requests };
}

describe("idleGapOf", () => {
  it("buckets the idle time at 1, 5 and 60 minutes", () => {
    expect(idleGapOf(undefined)).toBe("first");
    expect(idleGapOf(MIN - 1)).toBe("under_1m");
    expect(idleGapOf(MIN)).toBe("1m_to_5m");
    expect(idleGapOf(5 * MIN)).toBe("5m_to_60m");
    expect(idleGapOf(60 * MIN)).toBe("over_60m");
  });
});

describe("aggregateTreeMetrics", () => {
  // A HEAD that settles a fork, and one build node that asks you once, is answered after
  // 10 minutes, builds on, and is completed with Done.
  const head = {
    threadId: "1",
    turns: [
      turn("user", T0, [request(T0 + 1000)]),
      turn("fork_settle", T0 + 90 * MIN, [request(T0 + 90 * MIN + 500, { cacheRead: 3000 })]),
    ],
  };
  const build = {
    threadId: "2",
    turns: [
      turn("build", T0 + 2 * MIN, [
        request(T0 + 2 * MIN + 100),
        request(T0 + 2 * MIN + 30_000, { cacheRead: 1000, cacheWrite: 0, asksUser: true }),
      ]),
      turn("user", T0 + 12 * MIN + 30_000, [
        request(T0 + 12 * MIN + 31_000, { cacheRead: 1000, cacheWrite: 0 }),
      ]),
      turn("completion", T0 + 20 * MIN, [request(T0 + 20 * MIN + 1000)], true),
    ],
  };
  const metrics = aggregateTreeMetrics({
    rootId: "1",
    title: "Add export",
    threads: [head, build],
  });

  it("totals turns, requests, tokens and cost", () => {
    expect(metrics.threads).toBe(2);
    expect(metrics.total).toMatchObject({ turns: 5, requests: 6, output: 600, cacheRead: 5000 });
    expect(metrics.total.cost).toBeCloseTo(1.5);
  });

  it("lists only the kinds that occurred, in TURN_KINDS order", () => {
    expect(metrics.byKind.map(({ kind, turns, usage }) => [kind, turns, usage.requests])).toEqual([
      ["build", 1, 2],
      ["completion", 1, 1],
      ["fork_settle", 1, 1],
      ["user", 2, 2],
    ]);
  });

  it("measures cache hits by the idle time since the thread's previous request", () => {
    const gaps = Object.fromEntries(metrics.cacheByIdleGap.map((row) => [row.gap, row]));
    // Each thread's first request, then the build's 30 s retry, its 10 min wait, its 8 min one,
    // and the HEAD's 90 min one.
    expect(gaps["first"]).toMatchObject({ requests: 2, cacheRead: 0, hitRatio: 0 });
    expect(gaps["under_1m"]).toMatchObject({
      requests: 1,
      promptTokens: 1010,
      hitRatio: 1000 / 1010,
    });
    expect(gaps["1m_to_5m"]).toMatchObject({ requests: 0, promptTokens: 0, hitRatio: null });
    expect(gaps["5m_to_60m"]).toMatchObject({ requests: 2 });
    expect(gaps["over_60m"]).toMatchObject({ requests: 1, cacheRead: 3000 });
  });

  it("counts Done clicks and Needs-you waits", () => {
    expect(metrics.doneClicks).toBe(1);
    expect(metrics.needsYou).toEqual({
      stops: 1,
      open: 0,
      totalWaitMs: 10 * MIN,
      maxWaitMs: 10 * MIN,
    });
  });

  it("spans the wall time from the first turn to the last request", () => {
    expect(metrics.startedAt).toBe(T0);
    expect(metrics.endedAt).toBe(T0 + 90 * MIN + 500);
    expect(metrics.wallMs).toBe(90 * MIN + 500);
  });

  it("counts an unanswered ask_user as open, without a wait", () => {
    const open = aggregateTreeMetrics({
      rootId: "1",
      title: "",
      threads: [{ threadId: "2", turns: [turn("build", T0, [request(T0, { asksUser: true })])] }],
    });
    expect(open.needsYou).toEqual({ stops: 1, open: 1, totalWaitMs: 0, maxWaitMs: 0 });
  });

  it("reports an empty tree with null times", () => {
    const empty = aggregateTreeMetrics({ rootId: "1", title: "", threads: [] });
    expect(empty).toMatchObject({ threads: 0, startedAt: null, endedAt: null, wallMs: null });
    expect(empty.byKind).toEqual([]);
    expect(empty.cacheByIdleGap).toHaveLength(5);
  });
});
