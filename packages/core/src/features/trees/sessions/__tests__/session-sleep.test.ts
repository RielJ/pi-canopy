/** When idle sessions go to sleep and what keeps one awake, on the fake harness. */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ScriptedStep } from "@/features/harness/port/contract-fixture";
import { RequestIdSchema } from "@/features/harness/port/ids";
import type { RecordChange } from "../../records/thread-records";
import { COMMAND_WAIT_MS } from "../node-sessions";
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
  vi.waitFor(async () => expect(await isIdle(threadId)).toBe(true), { interval: 1 });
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

it("a command left running keeps its session awake, and the ten minutes count from its end", async () => {
  await say("build it");
  await quiet(fx.headId);
  const sessionId = sessionOf(fx.headId);
  fx.fake.setCommandAges({ sessionId, ages: [1000] });
  // Showing that it waits for the command does not make it count as busy.
  expect(await fx.nodes.sessions.isQuiet(fx.headId)).toBe(true);
  await after(SLEEP_AFTER_MS);
  await after(SLEEP_AFTER_MS);
  expect(await isAwake(fx.headId)).toBe(true);
  fx.fake.setCommandAges({ sessionId, ages: [] });
  await after(SLEEP_AFTER_MS - 1);
  expect(await isAwake(fx.headId)).toBe(true);
  await after(1);
  expect(await isAwake(fx.headId)).toBe(false);
  // Nor does asking about commands wake it.
  await after(SLEEP_AFTER_MS);
  expect(await isAwake(fx.headId)).toBe(false);
});

it("a command that runs for an hour, like a dev server, keeps no session awake", async () => {
  await say("serve it");
  await quiet(fx.headId);
  fx.fake.setCommandAges({ sessionId: sessionOf(fx.headId), ages: [COMMAND_WAIT_MS] });
  await after(0);
  await after(SLEEP_AFTER_MS);
  expect(await isAwake(fx.headId)).toBe(false);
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

// 25 sleeps and wakes take 4 to 10 s on a busy machine.
it(
  "messages sent at 25 different points of a sleep all arrive once",
  { timeout: 30_000 },
  async () => {
    const texts = Array.from({ length: 25 }, (_, index) => `message ${index}`);
    await say("hello");
    for (const [index, text] of texts.entries()) {
      await quiet(fx.headId);
      await after(0);
      fx.clock.now += SLEEP_AFTER_MS;
      const sendLater = async () => {
        for (let tick = 0; tick < index; tick += 1) await Promise.resolve();
        await say(text);
      };
      await Promise.all([fx.nodes.sleep.sweep(), sendLater()]);
    }
    await quiet(fx.headId);
    expect(messagesTo(fx, fx.headId)).toEqual(["hello", ...texts]);
  },
);

it("shows a session as asleep, then as waking until it has the message", async () => {
  const sleep = async () => (await fx.nodes.sessions.sleepState(fx.headId)) ?? "awake";
  await say("hello");
  await quiet(fx.headId);
  expect(await sleep()).toBe("awake");
  await after(0);
  await after(SLEEP_AFTER_MS);
  expect(await sleep()).toBe("asleep");

  const shown: Array<Promise<string>> = [];
  const stop = fx.records.onChange(({ id }) => {
    if (id === fx.headId) shown.push(sleep());
  });
  await say("again");
  stop();
  const states = await Promise.all(shown);
  expect(states[0]).toBe("waking");
  expect(await sleep()).toBe("awake");
});

it("tells listeners when a session goes to sleep", async () => {
  await say("hello");
  await quiet(fx.headId);
  await after(0);
  const changed = vi.fn<(change: RecordChange) => void>();
  const stop = fx.records.onChange(changed);
  await after(SLEEP_AFTER_MS);
  stop();
  expect(changed).toHaveBeenCalledWith({ kind: "thread", id: fx.headId });
});

it("a wake that fails says why, the session sleeps on, and a retry arrives once", async () => {
  await say("hello");
  await quiet(fx.headId);
  await after(0);
  await after(SLEEP_AFTER_MS);
  vi.spyOn(fx.fake, "deliver").mockRejectedValueOnce(new Error("pi stopped while it loaded todo"));
  const again = () =>
    fx.nodes.outbox.between(fx.headId, () =>
      fx.nodes.outbox.deliver(fx.headId, {
        requestId: RequestIdSchema.parse("again"),
        parts: [{ type: "text", markdown: "again" }],
        whenBusy: "steer",
      }),
    );
  expect(await again()).toEqual({
    ok: false,
    error: { kind: "harness_unavailable", message: "pi stopped while it loaded todo" },
  });
  expect(await fx.nodes.sessions.sleepState(fx.headId)).toBe("asleep");
  expect(await again()).toEqual({ ok: true, value: "delivered" });
  expect(messagesTo(fx, fx.headId)).toEqual(["hello", "again"]);
});

it("a session attached after a restart is announced once, so an open chat can follow it", async () => {
  await say("hello");
  await quiet(fx.headId);
  const after = await fx.restart();
  const changes: RecordChange[] = [];
  const stop = fx.records.onChange((change) => changes.push(change));
  await after.nodes.sessions.ensureSession(fx.headId);
  await after.nodes.sessions.ensureSession(fx.headId);
  stop();
  expect(changes).toEqual([{ kind: "thread", id: fx.headId }]);
});
