/** A turn whose process stopped goes on without the user, and does not do so forever. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ScriptedStep, ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { RequestIdSchema } from "@/features/harness/port/ids";
import { callTool, createNodeFixture, messagesTo, type NodeFixture } from "./node-testing";

const turn = (...steps: ScriptedStep[]): ScriptedTurn => ({ steps, usage: null });
const HOLD: ScriptedStep = { kind: "hold" };
const DONE: ScriptedStep = { kind: "text", text: "Done." };
const CALL: ScriptedStep = {
  kind: "toolCall",
  name: "bash",
  toolKind: "shell",
  paths: [],
  args: {},
  output: "ok",
};
const GO_ON = "Go on where you were";

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
});
afterEach(() => fx.close());

const eventually = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
const turnOf = (id: string) => fx.records.getThread(id)?.lastTurn;
const resumesOf = (id: string) =>
  messagesTo(fx, id).filter((message) => message.includes(GO_ON)).length;
const running = (id: string) => eventually(() => expect(turnOf(id)?.state.kind).toBe("running"));

function sessionOf(id: string) {
  const sessionId = fx.records.getThread(id)?.sessionId;
  if (sessionId === null || sessionId === undefined) throw new Error(`${id} has no session`);
  return sessionId;
}

async function send(id: string, text = "go"): Promise<void> {
  const sent = await fx.nodes.outbox.deliver(id, {
    requestId: RequestIdSchema.parse(`user-${text}`),
    parts: [{ type: "text", markdown: text }],
    whenBusy: "followUp",
  });
  if (!sent.ok) throw new Error(sent.error.message);
}
async function say(id: string, text?: string): Promise<void> {
  await send(id, text);
  await running(id);
}
const stopProcess = (id: string) => fx.fake.cut({ sessionId: sessionOf(id), by: "process" });

/** Lets the scheduler finish: a wrong message would be there. */
async function settled(nodes = fx.nodes): Promise<void> {
  nodes.scheduler.kick(fx.headId);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await nodes.outbox.flush(fx.headId);
}

/** The server and every process stop; a new server starts. */
async function reboot() {
  await fx.nodes.stop();
  const after = await fx.restart();
  return { ...after, start: () => after.nodes.start() };
}

it("goes on after its process stopped, for whom the turn was", async () => {
  fx.fake.script([turn(HOLD), turn(DONE)]);
  const seen: (string | undefined)[] = [];
  fx.records.onChange(() => seen.push(turnOf(fx.headId)?.state.kind));
  await say(fx.headId);
  await stopProcess(fx.headId);

  await eventually(() => expect(turnOf(fx.headId)?.state.kind).toBe("completed"));
  expect(resumesOf(fx.headId)).toBe(1);
  expect(turnOf(fx.headId)?.by).toBe("user");
  expect(turnOf(fx.headId)?.resumes).toBeUndefined();
  // Nobody was told that it failed.
  expect(seen).not.toContain("failed");
});

it("does not go on after the user's Stop or the step limit", async () => {
  fx.fake.script([turn(HOLD), turn(HOLD)]);
  await say(fx.headId);
  await fx.nodes.sessions.stopRun(fx.headId);
  await eventually(() => expect(turnOf(fx.headId)?.state.kind).toBe("aborted"));
  await say(fx.headId, "again");
  await fx.fake.cut({ sessionId: sessionOf(fx.headId), by: "limit" });
  await settled();
  expect(resumesOf(fx.headId)).toBe(0);
  expect(turnOf(fx.headId)?.state).toMatchObject({ kind: "failed", cut: "limit" });
});

it("stops when the resumed turn is cut off before it did anything", async () => {
  fx.fake.script([turn(HOLD), turn(HOLD), turn(HOLD), turn(DONE)]);
  await say(fx.headId);
  await stopProcess(fx.headId);
  await eventually(() => expect(resumesOf(fx.headId)).toBe(1));
  await running(fx.headId);
  await stopProcess(fx.headId);
  await settled();
  expect(resumesOf(fx.headId)).toBe(1);
  expect(turnOf(fx.headId)?.state).toMatchObject({ kind: "failed", cut: "process" });

  // A message from the user starts it over.
  await say(fx.headId, "again");
  await stopProcess(fx.headId);
  await eventually(() => expect(resumesOf(fx.headId)).toBe(2));
});

it("resumes a turn that gets further each time at most three times", async () => {
  fx.fake.script(Array.from({ length: 5 }, () => turn(CALL, HOLD)));
  await say(fx.headId);
  for (const count of [1, 2, 3]) {
    await stopProcess(fx.headId);
    await eventually(() => expect(resumesOf(fx.headId)).toBe(count));
    await eventually(() =>
      expect(turnOf(fx.headId)).toMatchObject({
        state: { kind: "running" },
        resumes: { count, progressed: true },
      }),
    );
  }
  await stopProcess(fx.headId);
  await settled();
  expect(resumesOf(fx.headId)).toBe(3);
  expect(turnOf(fx.headId)?.state.kind).toBe("failed");
});

it("tells the parent of a child that keeps being cut off, instead of a reminder", async () => {
  fx.fake.script([turn(HOLD), turn(HOLD)]);
  await callTool(fx, {
    threadId: fx.headId,
    name: "propose_children",
    callId: "propose",
    input: { children: [{ title: "a", brief: "Do a.", mode: "build" }] },
  });
  const child = () => {
    const found = fx.records.listThreads({ treeId: fx.headId }).find(({ title }) => title === "a");
    if (found === undefined) throw new Error("no child");
    return found.id;
  };
  await running(child());
  await stopProcess(child());
  await eventually(() => expect(resumesOf(child())).toBe(1));
  await running(child());
  await stopProcess(child());
  await eventually(() =>
    expect(messagesTo(fx, fx.headId).join("\n")).toContain("its process stopped during its turn"),
  );
  expect(messagesTo(fx, child())).toHaveLength(2);
});

it("leaves a node that waits for the user's answer", async () => {
  fx.fake.script([turn(HOLD)]);
  await say(fx.headId);
  await callTool(fx, {
    threadId: fx.headId,
    name: "ask_user",
    callId: "ask",
    input: { question: "Which one?" },
  });
  expect(fx.nodes.waits.isParked(fx.headId)).toBe(true);
  await stopProcess(fx.headId);
  await settled();
  expect(resumesOf(fx.headId)).toBe(0);
});

it("goes on after the server and the process stopped together, once", async () => {
  fx.fake.script([turn(HOLD), turn(DONE)]);
  await say(fx.headId);
  const after = await reboot();
  after.start();
  await eventually(() => expect(turnOf(fx.headId)?.state.kind).toBe("completed"));
  expect(resumesOf(fx.headId)).toBe(1);

  await after.nodes.stop();
  const again = await fx.restart();
  again.nodes.start();
  await settled(again.nodes);
  expect(resumesOf(fx.headId)).toBe(1);
});

it("does not wake a turn that still runs, or one from before turns were resumed", async () => {
  fx.fake.script([turn(HOLD)]);
  await say(fx.headId);
  const held = await reboot();
  vi.spyOn(held.fake, "isHeld").mockResolvedValue(true);
  held.start();
  await settled(held.nodes);
  expect(resumesOf(fx.headId)).toBe(0);

  await held.nodes.stop();
  fx.records.updateThread({
    id: fx.headId,
    patch: { lastTurn: { by: "user", state: { kind: "running" } } },
  });
  const old = await fx.restart();
  old.nodes.start();
  await settled(old.nodes);
  expect(resumesOf(fx.headId)).toBe(0);
});

it("does not wake a turn that finished while no server ran", async () => {
  fx.fake.script([turn(DONE)]);
  await send(fx.headId);
  await eventually(() => expect(turnOf(fx.headId)?.state.kind).toBe("completed"));
  await fx.nodes.stop();
  // As if its end was not heard.
  fx.records.updateThread({
    id: fx.headId,
    patch: { lastTurn: { by: "user", state: { kind: "running", startedAt: 1 } } },
  });
  const after = await fx.restart();
  after.nodes.start();
  await eventually(() => expect(turnOf(fx.headId)?.state.kind).toBe("completed"));
  expect(resumesOf(fx.headId)).toBe(0);
});
