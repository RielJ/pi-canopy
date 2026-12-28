/** What counts as a node's work, on the fake harness and the test's clock. */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { pino } from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ScriptedStep } from "@/features/harness/port/contract-fixture";
import { RequestIdSchema } from "@/features/harness/port/ids";
import { createNodeFixture, type NodeFixture } from "../../sessions/__tests__/node-testing";
import { createWorkClock } from "../work-clock";

const MINUTE = 60_000;
const HOLD: ScriptedStep = { kind: "hold" };

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
});
afterEach(() => fx.close());

function sessionOf(threadId: ThreadId) {
  const sessionId = fx.records.getThread(threadId)?.sessionId ?? null;
  if (sessionId === null) throw new Error(`${threadId} has no session`);
  return sessionId;
}

async function say(text: string, ...steps: ScriptedStep[]): Promise<void> {
  fx.fake.script([{ steps, usage: null }]);
  await fx.nodes.outbox.between(fx.headId, () =>
    fx.nodes.outbox.deliver(fx.headId, {
      requestId: RequestIdSchema.parse(text),
      parts: [{ type: "text", markdown: text }],
      whenBusy: "followUp",
    }),
  );
}

const clock = () => fx.nodes.workClock;
const isCounting = () => clock().workOf(fx.headId)?.since !== undefined;
const counts = (expected: boolean) =>
  vi.waitFor(() => expect(isCounting()).toBe(expected), { interval: 1 });
const minutes = () => (clock().workedMs(fx.headId) ?? 0) / MINUTE;

/** Time passes as it does with the server up: with ticks. */
function pass(count: number): void {
  for (let half = 0; half < count * 2; half += 1) {
    fx.clock.now += MINUTE / 2;
    clock().tick();
  }
}

it("counts turns, and not the idle time between them", async () => {
  await say("one", HOLD);
  await counts(true);
  pass(5);
  expect(minutes()).toBe(5);

  fx.fake.release({ sessionId: sessionOf(fx.headId) });
  await counts(false);
  pass(60);
  expect(minutes()).toBe(5);

  await say("two", HOLD);
  await counts(true);
  pass(2);
  expect(minutes()).toBe(7);
});

it("stops while a command waits for the machine", async () => {
  await say("one", HOLD);
  await counts(true);
  pass(1);
  const activity = await fx.fake.activity({ sessionId: sessionOf(fx.headId) });
  if (!activity.ok || activity.value.kind !== "running") throw new Error("not running");
  const queued = vi
    .spyOn(fx.fake, "activity")
    .mockResolvedValue({ ok: true, value: { ...activity.value, isQueued: true } });
  clock().check(fx.headId);
  await counts(false);
  pass(30);
  queued.mockRestore();
  clock().check(fx.headId);
  await counts(true);
  pass(1);
  expect(minutes()).toBe(2);
});

it("stops while the harness holds the turn on an approval", async () => {
  await say(
    "one",
    { kind: "requireApproval" },
    {
      kind: "toolCall",
      name: "bash",
      toolKind: "shell",
      paths: [],
      args: { command: "ls" },
      output: "",
    },
  );
  await vi.waitFor(() => expect(fx.nodes.waits.isTurnHeld(fx.headId)).toBe(true));
  await counts(false);
  pass(30);
  expect(minutes()).toBe(0);
});

it("leaves out the time the machine slept", async () => {
  await say("one", HOLD);
  await counts(true);
  pass(3);
  fx.clock.now += 8 * 60 * MINUTE;
  clock().tick();
  pass(1);
  expect(minutes()).toBe(4);
});

it("goes on from what was saved after a restart", async () => {
  await say("one", HOLD);
  await counts(true);
  pass(3);
  const next = createWorkClock({
    ...fx,
    waits: fx.nodes.waits,
    log: pino({ level: "silent" }),
    now: () => fx.clock.now,
  });
  expect(next.workOf(fx.headId)).toEqual({ ms: 3 * MINUTE });
  next.start();
  await vi.waitFor(() => expect(next.workOf(fx.headId)?.since).toBe(fx.clock.now));
  next.stop();
});
