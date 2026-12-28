import { TreeMetricsViewSchema } from "@pi-canopy/shared/metrics/tree-metrics";
import { afterEach, describe, expect, it } from "vitest";
import { EntryKeySchema } from "@/features/harness/port/ids";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import {
  createRouteFixture,
  eventually,
  report,
  type RouteFixture,
} from "../../__tests__/route-testing";
import type { StoredCard } from "../../cards/card-store";
import { createCheckRecords } from "../../landing/check-records";
import { type MeasuredThread, treeMetrics } from "../tree-metrics";
import { createTreeCounts, type TreeCounts } from "../tree-counts";
import { turnKindOf } from "../turn-kind";

const MINUTE = 60_000;
const key = (id: string) => EntryKeySchema.parse(id);
const usage = (input: number, cacheRead: number | null) => ({
  model: "m",
  input,
  output: 1,
  cacheRead,
  cacheWrite: null,
});
const user = (id: string, at: number): TranscriptEntry => ({
  kind: "user",
  key: key(id),
  at,
  parts: [{ type: "text", markdown: id }],
});
/** One reply and the usage entry of its turn. */
const reply = (id: string, at: number, used = usage(10, 30)): TranscriptEntry[] => [
  { kind: "assistant", key: key(id), at, parts: [], usage: used },
  { kind: "usage", key: key(`${id}:usage`), usage: used },
];
const thread = (
  entries: readonly TranscriptEntry[],
  rest: Partial<MeasuredThread> = {},
): MeasuredThread => ({ entries, parentEntries: [], canopyRequests: new Map(), ...rest });
const COUNTS: TreeCounts = {
  failedChecks: null,
  reopenedNodes: 0,
  blockedNodes: 0,
  mergedNodes: 0,
};
const measure = (
  threads: readonly MeasuredThread[],
  cards: readonly StoredCard[] = [],
  counts = COUNTS,
) => TreeMetricsViewSchema.parse(treeMetrics({ rootId: "t", title: "T", threads, cards, counts }));

describe("treeMetrics", () => {
  it("adds up turns by what started them, and cache hits by the idle time before them", () => {
    const entries = [
      user("u1", 0),
      ...reply("a1", 1_000, usage(40, 0)),
      user("u2", 2 * MINUTE),
      ...reply("a2", 2 * MINUTE + 1_000),
    ];
    const metrics = measure([
      thread(entries, { canopyRequests: new Map([["u2", "node-outbox:report:x:1"]]) }),
    ]);
    expect(metrics.total).toEqual({
      requests: 2,
      input: 50,
      output: 2,
      cacheRead: 30,
      cacheWrite: null,
      cost: null,
      turns: 2,
    });
    expect(metrics.byKind.map(({ kind, turns }) => [kind, turns])).toEqual([
      ["roll_up", 1],
      ["user", 1],
    ]);
    expect(metrics.cacheByIdleGap).toEqual([
      { gap: "first", requests: 1, promptTokens: 40, cacheRead: 0, hitRatio: 0 },
      { gap: "under_1m", requests: 0, promptTokens: null, cacheRead: null, hitRatio: null },
      { gap: "1m_to_5m", requests: 1, promptTokens: 40, cacheRead: 30, hitRatio: 0.75 },
      { gap: "5m_to_60m", requests: 0, promptTokens: null, cacheRead: null, hitRatio: null },
      { gap: "over_60m", requests: 0, promptTokens: null, cacheRead: null, hitRatio: null },
    ]);
    expect(metrics).toMatchObject({ startedAt: 0, endedAt: 2 * MINUTE + 1_000 });
  });

  it("divides all tokens over the merged nodes, and has no number without either", () => {
    const threads = [thread([user("u1", 0), ...reply("a1", 1_000)])];
    const merged = { ...COUNTS, mergedNodes: 2 };
    expect(measure(threads, [], merged).tokensPerMergedNode).toBe(20.5);
    expect(measure(threads).tokensPerMergedNode).toBeNull();
    expect(measure([thread([])], [], merged).tokensPerMergedNode).toBeNull();
  });

  it("counts what a fork copied from its parent once", () => {
    const parentEntries = [user("u1", 0), ...reply("a1", 1_000)];
    const fork = [...parentEntries, user("u2", 5_000), ...reply("a2", 6_000)];
    const metrics = measure([thread(parentEntries), thread(fork, { parentEntries })]);
    expect(metrics.total).toMatchObject({ turns: 2, requests: 2, input: 20 });
  });

  it("does not take a child's own first entry for a copy when only the key is the same", () => {
    const parentEntries = [user("e1", 0), ...reply("e2", 1_000)];
    const child = [user("e1", 5_000), ...reply("e2", 6_000)];
    const metrics = measure([thread(parentEntries), thread(child, { parentEntries })]);
    expect(metrics.total).toMatchObject({ turns: 2 });
  });

  it("keeps unreported usage null", () => {
    const entries: TranscriptEntry[] = [
      user("u1", 0),
      { kind: "assistant", key: key("a1"), at: 1, parts: [] },
    ];
    expect(measure([thread(entries)]).total).toMatchObject({ requests: 1, input: null });
    expect(measure([thread([])])).toMatchObject({ total: null, byKind: [], startedAt: null });
  });

  it("counts the cards of one ask_user call as one stop, until the last answer", () => {
    const card = (id: string, callKey: string, state: StoredCard["state"]): StoredCard => ({
      threadId: "n",
      card: {
        kind: "approval",
        id,
        key: `card:${id}`,
        callId: id,
        tool: "t",
        reason: "",
        detail: "",
        grants: [],
      },
      purpose: { kind: "askUser", callKey, question: "?" },
      createdAt: 1_000,
      state,
    });
    const answered = (at: number): StoredCard["state"] => ({
      kind: "answered",
      answer: { kind: "approval", approve: true },
      delivery: "now",
      at,
      from: "n",
    });
    const cards = [
      card("1", "a", answered(2_000)),
      card("2", "a", answered(5_000)),
      card("3", "b", { kind: "open" }),
      card("4", "c", { kind: "withdrawn" }),
    ];
    expect(measure([], cards).needsYou).toEqual({
      stops: 3,
      open: 1,
      totalWaitMs: 4_000,
      maxWaitMs: 4_000,
    });
  });
});

describe("turnKindOf", () => {
  it.each([
    [undefined, "user"],
    ["r-1", "user"],
    ["node-outbox:child-start:a", "build"],
    ["node-outbox:card-answer:c1:brief", "brief"],
    ["node-outbox:card-answer:c1", "answer"],
    ["node-outbox:ask:q:a", "question"],
    ["node-outbox:ask-reminder:a:q", "nudge"],
    ["node-outbox:drop:a:r", "head_wake"],
  ])("%s is %s", (requestId, kind) => expect(turnKindOf(requestId)).toBe(kind));
});

describe("GET /roots/:id/metrics", () => {
  let fx: RouteFixture;
  afterEach(() => fx.close());

  it("counts reopened and blocked nodes once each, and nothing that was not kept", async () => {
    fx = await createRouteFixture();
    const { store, records } = fx;
    const countsOf = createTreeCounts({ store });
    for (const id of ["a", "b"]) fx.child(id, { lifecycle: "completed" });
    expect(countsOf(fx.headId)).toEqual(COUNTS);
    for (let times = 0; times < 2; times += 1) {
      records.updateThread({ id: "a", patch: { lifecycle: "active", reportedAt: null } });
      records.updateThread({ id: "a", patch: { reportedAt: 1, reportResult: "blocked" } });
      records.updateThread({ id: "a", patch: { lifecycle: "completed", reportResult: "done" } });
    }
    // Active again only because a node below it is.
    records.updateThread({ id: "b", patch: { lifecycle: "active" } });
    const checks = createCheckRecords({ store });
    checks.passed("b", []);
    expect(countsOf(fx.headId)).toMatchObject({
      failedChecks: 0,
      reopenedNodes: 1,
      blockedNodes: 1,
    });
    checks.failed("b", ["tsc"]);
    checks.force("b", "Known.");
    // A node from before canopy kept this.
    store.db.exec("UPDATE threads SET was_reopened = NULL, was_blocked = NULL WHERE id = 'b'");
    expect(countsOf(fx.headId)).toMatchObject({
      failedChecks: 1,
      reopenedNodes: null,
      blockedNodes: null,
    });
  });

  it("measures a real tree, and is 404 for no tree", async () => {
    fx = await createRouteFixture();
    fx.child("a");
    fx.fake.script([
      { steps: [{ kind: "text", text: "Hi." }, report], usage: usage(10, 3) },
      { steps: [{ kind: "text", text: "Good." }], usage: usage(20, 5) },
    ]);
    await fx.write("POST", "/threads/a/start");
    await eventually(async () => {
      const { status, json } = await fx.call("GET", `/roots/${fx.headId}/metrics`);
      expect(status).toBe(200);
      const metrics = TreeMetricsViewSchema.parse(json);
      expect(metrics).toMatchObject({ threads: 2, total: { turns: 2, input: 30, cacheRead: 8 } });
      expect(metrics.byKind.map(({ kind }) => kind)).toEqual(["build", "roll_up"]);
    });
    expect((await fx.call("GET", "/roots/nope/metrics")).status).toBe(404);
  });
});
