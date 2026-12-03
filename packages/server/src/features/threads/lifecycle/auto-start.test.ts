/**
 * The auto-start watcher's reopen feedback (thread-structure FR-R1): a node its parent reopened
 * gets the verdict as its next message, once, and a stopped node gets nothing.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ThreadDoc, Verdict } from "@pi-canopy/shared/threads/thread-doc";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadDocs } from "../thread-docs";
import { createAutoStart, feedbackText, pendingFeedback, type StartSend } from "./auto-start";
import { apiOf, type Booted, complete, headLedTesting } from "./head-led-testing";
import { createJudge } from "./judge";

const ctx = BACKGROUND_CONTEXT;
const { setUp, tearDown, boot, feature } = headLedTesting("auto-start");

beforeEach(setUp);
afterEach(tearDown);

type Sent = Parameters<StartSend>[0];

function watch(booted: Booted, result: Awaited<ReturnType<StartSend>> = { kind: "accepted" }) {
  const sent: Sent[] = [];
  const autoStart = createAutoStart({
    harness: booted.server.harness,
    projection: booted.threads.projection(),
    send: async (input) => {
      sent.push(input);
      return result;
    },
    log: pino({ level: "silent" }),
    context: ctx,
  });
  return { sent, autoStart };
}

async function reopen(booted: Booted, areaId: string, childId: string, callId: string) {
  const judge = createJudge({ projection: booted.threads.projection(), context: ctx });
  await complete(booted, childId);
  return judge({
    threadId: areaId,
    childId,
    tag: "tests",
    feedback: "The token test fails on dark mode.",
    callId,
    api: apiOf(booted.server.harness),
  });
}

describe("reopen feedback delivery (thread-structure FR-R1)", () => {
  it("sends the newest verdict once with its request id, then marks it delivered", async () => {
    const booted = await boot();
    const { area, child } = await feature(booted);
    await reopen(booted, area, child, "call-1");
    const { sent, autoStart } = watch(booted);
    await autoStart.settled();
    await autoStart.settled();
    autoStart.stop();

    expect(sent).toEqual([
      {
        threadId: child,
        mode: "build",
        requestId: `verdict:${child}:call-1`,
        text:
          '[Reopened by "Area": tests]\n\nThe token test fails on dark mode.\n\n' +
          "Fix this on your branch, then finish as before.",
      },
    ]);
    const doc = booted.threads.projection().thread(child)?.doc;
    expect(doc?.verdicts?.[0]?.delivered).toBe(true);
    expect(doc === undefined ? "missing" : pendingFeedback(doc)).toBeUndefined();
  });

  it("keeps the feedback pending when the send is refused", async () => {
    const booted = await boot();
    const { area, child } = await feature(booted);
    await reopen(booted, area, child, "call-1");
    const { sent, autoStart } = watch(booted, { kind: "not_found" });
    await autoStart.settled();
    autoStart.stop();

    expect(sent).toHaveLength(1);
    const doc = booted.threads.projection().thread(child)?.doc;
    expect(doc?.verdicts?.[0]?.delivered).toBeUndefined();
  });
});

describe("a tree at its spend budget (tree workflow K10)", () => {
  async function setBudget(booted: Booted, rootId: string, budget: ThreadDoc["budget"]) {
    const projection = booted.threads.projection();
    await booted.server.harness.commit(async (tx) => {
      const root = projection.thread(rootId);
      if (root === undefined) throw new Error("no root");
      const row = await tx.doc(ThreadDocs, rootId, root.doc);
      if (budget === undefined) delete row.budget;
      else row.budget = budget;
    }, ctx);
  }

  it("holds reopen feedback while paused and delivers it once the budget is raised", async () => {
    const booted = await boot();
    const { rootId, area, child } = await feature(booted);
    await setBudget(booted, rootId, { usd: 10, spentUsd: 12, overAt: 1 });
    await reopen(booted, area, child, "call-1");
    const { sent, autoStart } = watch(booted);
    await autoStart.settled();
    expect(sent).toEqual([]);

    await setBudget(booted, rootId, { usd: 20, spentUsd: 12 });
    await vi.waitFor(() => expect(sent.map((s) => s.threadId)).toEqual([child]));
    autoStart.stop();
  });
});

describe("a tree that waits for another tree (multi-tree Grow FR-W4)", () => {
  async function setWaitsOn(booted: Booted, rootId: string, waitsOn: string[] | undefined) {
    const projection = booted.threads.projection();
    await booted.server.harness.commit(async (tx) => {
      const root = projection.thread(rootId);
      if (root === undefined) throw new Error("no root");
      const row = await tx.doc(ThreadDocs, rootId, root.doc);
      if (waitsOn === undefined) delete row.waitsOn;
      else row.waitsOn = waitsOn;
    }, ctx);
  }

  it("sends nothing while the tree waits and resumes once waitsOn is cleared", async () => {
    const booted = await boot();
    const { rootId, area, child } = await feature(booted);
    await setWaitsOn(booted, rootId, ["other-root"]);
    await reopen(booted, area, child, "call-1");
    const { sent, autoStart } = watch(booted);
    await autoStart.settled();
    expect(sent).toEqual([]);
    expect(await autoStart.start(child)).toMatchObject({
      kind: "conflict",
      message: expect.stringContaining('waits for "other-root" to merge'),
    });

    await setWaitsOn(booted, rootId, undefined);
    await vi.waitFor(() => expect(sent.map((s) => s.threadId)).toEqual([child]));
    autoStart.stop();
  });
});

describe("pendingFeedback", () => {
  const verdict = (tag: Verdict["tag"], delivered?: true): Verdict => ({
    tag,
    feedback: "fix",
    at: 1,
    requestId: `v-${tag}`,
    ...(delivered === undefined ? {} : { delivered }),
  });

  it("is the newest undelivered verdict of a live active node, and nothing once stopped", async () => {
    const booted = await boot();
    const { child } = await feature(booted);
    const base = booted.threads.projection().thread(child)?.doc;
    if (base === undefined) throw new Error("no child");
    const active = { ...base, lifecycle: "active" as const };

    expect(pendingFeedback({ ...active, verdicts: [verdict("tests")] })).toEqual(verdict("tests"));
    expect(pendingFeedback({ ...active, verdicts: [verdict("tests", true)] })).toBeUndefined();
    expect(
      pendingFeedback({ ...active, verdicts: [verdict("tests", true), verdict("tests")] }),
    ).toBeUndefined();
    expect(
      pendingFeedback({ ...active, lifecycle: "completed", verdicts: [verdict("tests")] }),
    ).toBeUndefined();
    expect(pendingFeedback({ ...active, archived: true, verdicts: [verdict("scope")] })).toBe(
      undefined,
    );
  });

  it("names the judge in the message", () => {
    expect(feedbackText(verdict("build"), "UI area")).toBe(
      '[Reopened by "UI area": build]\n\nfix\n\nFix this on your branch, then finish as before.',
    );
  });
});
