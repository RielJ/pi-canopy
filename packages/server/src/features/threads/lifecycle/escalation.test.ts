/**
 * Question routing in a HEAD-led feature (thread-structure FR-E1, FR-E3, AC-B4) through a real
 * server and Harness on temp SQLite. Needs-you comes from the runs feature, which is not booted
 * here, so the `answer_child` success path reads a stubbed status.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AskUserArgs } from "@pi-canopy/shared/threads/ask-user";
import {
  CHILD_QUESTION_ENTRY_KIND,
  PARENT_ANSWER_ENTRY_KIND,
} from "@pi-canopy/shared/threads/transcript-entries";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEscalation } from "./escalation";
import { apiOf, entriesOfKind, headLedTesting } from "./head-led-testing";

const ctx = BACKGROUND_CONTEXT;
const { setUp, tearDown, boot, feature } = headLedTesting("escalation");

beforeEach(setUp);
afterEach(tearDown);

const forParent: AskUserArgs = { question: "Which accent colour?", for: "parent" };

describe("question routing (thread-structure FR-E1, AC-B4)", () => {
  it("posts a for: parent question on the parent once, even when the call reruns", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { area, child } = await feature(booted);
    const escalation = createEscalation({ projection: booted.threads.projection(), context: ctx });
    const ask = () =>
      escalation.routeQuestion({
        threadId: child,
        asked: forParent,
        callId: "call-1",
        api: apiOf(harness),
      });
    await ask();
    await ask();
    const posted = await entriesOfKind(harness, area, CHILD_QUESTION_ENTRY_KIND);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.data).toEqual({
      fromThreadId: child,
      title: "Child",
      summary: "Which accent colour?",
    });
  });

  it("wakes no one for a user question, or outside a head-led feature", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const led = await feature(booted);
    const driverLed = await feature(booted, { headLed: false });
    const escalation = createEscalation({ projection: booted.threads.projection(), context: ctx });
    await escalation.routeQuestion({
      threadId: led.child,
      asked: { question: "May I widen the scope?", for: "user" },
      callId: "call-u",
      api: apiOf(harness),
    });
    await escalation.routeQuestion({
      threadId: driverLed.child,
      asked: forParent,
      callId: "call-d",
      api: apiOf(harness),
    });
    expect(await entriesOfKind(harness, led.area, CHILD_QUESTION_ENTRY_KIND)).toEqual([]);
    expect(await entriesOfKind(harness, driverLed.area, CHILD_QUESTION_ENTRY_KIND)).toEqual([]);
  });

  it("passes a question up: a sub-head asks the HEAD, and the HEAD routes no further", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, area } = await feature(booted);
    const escalation = createEscalation({ projection: booted.threads.projection(), context: ctx });
    await escalation.routeQuestion({
      threadId: area,
      asked: { question: 'Child asks: "Which accent colour?"', for: "parent" },
      callId: "call-up",
      api: apiOf(harness),
    });
    expect(await entriesOfKind(harness, rootId, CHILD_QUESTION_ENTRY_KIND)).toHaveLength(1);
    // The HEAD has no parent: its question goes to you as Needs you, and no entry is posted.
    await escalation.routeQuestion({
      threadId: rootId,
      asked: forParent,
      callId: "call-head",
      api: apiOf(harness),
    });
    expect(await entriesOfKind(harness, rootId, CHILD_QUESTION_ENTRY_KIND)).toHaveLength(1);
  });
});

describe("answer_child (thread-structure FR-E1)", () => {
  it("places the answer on a waiting child, and refuses other threads", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, area, child } = await feature(booted);
    const projection = booted.threads.projection();
    const waiting = new Set([child]);
    const escalation = createEscalation({
      projection: {
        thread: (id) => projection.thread(id),
        status: (id) =>
          waiting.has(id) ? { kind: "needs_you", cause: "ask_user" } : projection.status(id),
      },
      context: ctx,
    });
    const answer = (threadId: string, childId: string) =>
      escalation.answerChild({
        threadId,
        childId,
        answer: "Use the brand teal.",
        callId: "call-a",
        api: apiOf(harness),
      });

    expect(await answer(rootId, child)).toEqual({
      ok: false,
      message: `${child} is not one of your children.`,
    });
    expect(await answer(rootId, area)).toEqual({
      ok: false,
      message: '"Area" is not waiting on a question.',
    });
    expect(await answer(area, child)).toEqual({ ok: true });
    expect(await answer(area, child)).toEqual({ ok: true });
    const answers = await entriesOfKind(harness, child, PARENT_ANSWER_ENTRY_KIND);
    expect(answers).toHaveLength(1);
    expect(answers[0]?.data).toEqual({
      fromThreadId: area,
      title: "Area",
      summary: "Use the brand teal.",
    });
  });
});
