/** When idle sessions go to sleep and what keeps one awake, on the fake harness. */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ScriptedStep } from "@/features/harness/port/contract-fixture";
import { RequestIdSchema } from "@/features/harness/port/ids";
import { SLEEP_AFTER_MS } from "../session-sleep";
import { callTool, createNodeFixture, messagesTo, type NodeFixture } from "./node-testing";

const HOLD: ScriptedStep = { kind: "hold" };

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
});
afterEach(() => fx.close());

const script = (...steps: ScriptedStep[]) => fx.fake.script([{ steps, usage: null }]);

function sessionOf(threadId: ThreadId) {
  const sessionId = fx.records.getThread(threadId)?.sessionId ?? null;
  if (sessionId === null) throw new Error(`${threadId} has no session`);
  return sessionId;
}

async function say(text: string): Promise<void> {
  const sent = await fx.nodes.outbox.between(fx.headId, () =>
    fx.nodes.outbox.deliver(fx.headId, {
      requestId: RequestIdSchema.parse(text),
      parts: [{ type: "text", markdown: text }],
      whenBusy: "followUp",
    }),
  );
  expect(sent).toEqual({ ok: true, value: "delivered" });
}

const isIdle = async (threadId: ThreadId) => !(await fx.nodes.sessions.isWorking(threadId));
const quiet = (threadId: ThreadId) =>
  vi.waitFor(async () => expect(await isIdle(threadId)).toBe(true));
const isAwake = (threadId: ThreadId) => fx.fake.isHeld({ sessionId: sessionOf(threadId) });

/** Sweeps once `ms` later. */
async function after(ms: number): Promise<void> {
  fx.clock.now += ms;
  await fx.nodes.sleep.sweep();
}

it("a session sleeps after ten idle minutes, and the next message wakes it", async () => {
  await say("hello");
  await quiet(fx.headId);
  await after(SLEEP_AFTER_MS - 1);
  expect(await isAwake(fx.headId)).toBe(true);
  await after(1);
  expect(await isAwake(fx.headId)).toBe(false);

  await say("again");
  await quiet(fx.headId);
  expect(await isAwake(fx.headId)).toBe(true);
  expect(messagesTo(fx, fx.headId)).toEqual(["hello", "again"]);
  // The ten minutes start over.
  await after(SLEEP_AFTER_MS - 1);
  expect(await isAwake(fx.headId)).toBe(true);
});

it("a running turn keeps its session awake, and the ten minutes count from its end", async () => {
  script(HOLD);
  await say("work");
  await after(SLEEP_AFTER_MS * 3);
  expect(await isAwake(fx.headId)).toBe(true);
  fx.fake.release({ sessionId: sessionOf(fx.headId) });
  await quiet(fx.headId);
  await after(SLEEP_AFTER_MS - 1);
  expect(await isAwake(fx.headId)).toBe(true);
  await after(1);
  expect(await isAwake(fx.headId)).toBe(false);
});

it("background work keeps its session awake", async () => {
  script({ kind: "background", runId: "bg-1", runKind: "subagent", label: "Dev server" });
  await say("start it");
  await after(SLEEP_AFTER_MS);
  await after(SLEEP_AFTER_MS);
  expect(await isAwake(fx.headId)).toBe(true);
});

it("a question that waits for the user keeps its session awake", async () => {
  await callTool(fx, {
    threadId: fx.headId,
    name: "ask_user",
    callId: "ask",
    input: { question: "Which one?" },
  });
  await after(SLEEP_AFTER_MS);
  await after(SLEEP_AFTER_MS);
  expect(await isAwake(fx.headId)).toBe(true);
});

it("a working agent keeps the sessions above it awake, and an idle head does not keep it", async () => {
  script(HOLD);
  await callTool(fx, {
    threadId: fx.headId,
    name: "propose_children",
    callId: "propose",
    input: { children: [{ title: "Agent", brief: "Do it.", mode: "build" }] },
  });
  const agent = await vi.waitFor(() => {
    const found = fx.records.listThreads({ treeId: fx.headId }).find((t) => t.title === "Agent");
    if (found === undefined || found.sessionId === null) throw new Error("not started");
    return found.id;
  });
  await vi.waitFor(async () => expect(await isIdle(agent)).toBe(false));
  await after(SLEEP_AFTER_MS);
  await after(SLEEP_AFTER_MS);
  expect([await isAwake(fx.headId), await isAwake(agent)]).toEqual([true, true]);
});

it("a message sent while its session is put to sleep still arrives", async () => {
  await say("hello");
  await quiet(fx.headId);
  await after(0);
  fx.clock.now += SLEEP_AFTER_MS;
  await Promise.all([fx.nodes.sleep.sweep(), say("during")]);
  await quiet(fx.headId);
  expect(messagesTo(fx, fx.headId)).toEqual(["hello", "during"]);
});
