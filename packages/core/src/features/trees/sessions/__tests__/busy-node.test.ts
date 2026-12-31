/** Canopy's messages to a node whose turn runs: they wait, and a Stop does not lose them. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { RequestIdSchema } from "@/features/harness/port/ids";
import { callTool, createNodeFixture, messagesTo, type NodeFixture } from "./node-testing";

const HOLD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
  fx.fake.script([HOLD, HOLD, HOLD]);
  await say("go");
});
afterEach(() => fx.close());

const eventually = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
const pause = () => new Promise((resolve) => setTimeout(resolve, 100));
const texts = (id = fx.headId) => messagesTo(fx, id);
const stateOf = (id = fx.headId) => fx.records.getThread(id)?.lastTurn?.state.kind;

/** The user types a message. */
async function say(text: string, whenBusy: "steer" | "interrupt" = "steer") {
  const sent = await fx.nodes.outbox.between(fx.headId, () =>
    fx.nodes.outbox.deliver(fx.headId, {
      requestId: RequestIdSchema.parse(`user:${text}`),
      parts: [{ type: "text", markdown: text }],
      whenBusy,
    }),
  );
  expect(sent).toMatchObject({ ok: true });
}

async function post(key: string, nodes = fx.nodes) {
  nodes.outbox.post({ key, threadId: fx.headId, text: `text ${key}` });
  await nodes.outbox.flush(fx.headId);
}

function sessionOf(id = fx.headId) {
  const sessionId = fx.records.getThread(id)?.sessionId;
  if (sessionId === null || sessionId === undefined) throw new Error("no session");
  return sessionId;
}
const release = (fake = fx.fake, id = fx.headId) => fake.release({ sessionId: sessionOf(id) });

it("sends each message once, in order, a turn at a time", async () => {
  await post("one");
  await post("two");
  expect(texts()).toEqual(["go"]);
  expect(fx.nodes.outbox.isPending(fx.headId)).toBe(true);

  release();
  await eventually(() => expect(texts()).toEqual(["go", "text one"]));
  await pause();
  expect(texts()).toHaveLength(2);
  release();
  await eventually(() => expect(texts()).toEqual(["go", "text one", "text two"]));
  release();
  await eventually(() => expect(stateOf()).toBe("completed"));
  await pause();
  expect(texts()).toHaveLength(3);
  expect(fx.nodes.outbox.isPending(fx.headId)).toBe(false);
});

it("sends the news that waits in one turn, and a message with a turn of its own apart", async () => {
  for (const key of ["report:a", "drop:b", "ask-answer:q", "report:c", "drop:d"]) await post(key);
  release();
  await eventually(() => expect(texts()).toEqual(["go", "text report:a\n\ntext drop:b"]));
  release();
  await eventually(() => expect(texts().at(-1)).toBe("text ask-answer:q"));
  release();
  await eventually(() => expect(texts().at(-1)).toBe("text report:c\n\ntext drop:d"));
  expect(fx.nodes.outbox.isPending(fx.headId)).toBe(false);
});

it("sends news that is posted again no second time, alone or with other news", async () => {
  for (const key of ["report:a", "unreachable:b"]) await post(key);
  release();
  await eventually(() => expect(texts()).toHaveLength(2));
  // The turn still runs, so these wait together: `b` went along before, `a` under its own id.
  for (const key of ["unreachable:b", "report:c", "report:a", "unreachable:b", "drop:d"]) {
    await post(key);
  }
  release();
  await eventually(() => expect(texts()).toHaveLength(3));
  release();
  await eventually(() => expect(fx.nodes.outbox.isPending(fx.headId)).toBe(false));
  const all = texts().join("\n\n");
  const sentKeys = [...all.matchAll(/text (\S+)/g)].map(([, key]) => key);
  expect(sentKeys.toSorted()).toEqual(["drop:d", "report:a", "report:c", "unreachable:b"]);
});

it.each([
  { arrived: true, title: "it did" },
  { arrived: false, title: "it did not" },
])("sends all news once when it is not known whether it arrived: $title", async ({ arrived }) => {
  await post("report:a");
  await post("report:b");
  const deliver = fx.fake.deliver.bind(fx.fake);
  // The process of the harness stops before it says whether it took it.
  const spy = vi.spyOn(fx.fake, "deliver").mockImplementationOnce(async (message) => {
    if (arrived) await deliver(message);
    throw new Error("The host stopped.");
  });
  release();
  await eventually(() => expect(spy).toHaveBeenCalledTimes(1));
  await post("report:c");
  release();
  await eventually(() => {
    expect(texts()).toEqual(["go", "text report:a\n\ntext report:b", "text report:c"]);
    expect(fx.nodes.outbox.isPending(fx.headId)).toBe(false);
  });
});

it("counts the end of a turn as activity, so what the turn changed is loaded again", async () => {
  const before = fx.records.getThread(fx.headId)?.lastActivityAt ?? 0;
  fx.clock.now += 60_000;
  release();
  await eventually(() => expect(stateOf()).toBe("completed"));
  expect(fx.records.getThread(fx.headId)?.lastActivityAt).toBe(before + 60_000);
});

it("does not start a node the user stopped; the message goes before the next one", async () => {
  await post("one");
  await fx.nodes.sessions.stopRun(fx.headId);
  fx.nodes.scheduler.kick(fx.headId);
  await pause();
  expect(stateOf()).toBe("aborted");
  expect(texts()).toEqual(["go"]);
  expect(fx.nodes.outbox.isPending(fx.headId)).toBe(false);
  // The same message posted again is still one message.
  await post("one");
  expect(texts()).toEqual(["go"]);

  await say("next");
  expect(texts()).toEqual(["go", "text one\n\nnext"]);
  release();
  await pause();
  expect(texts()).toHaveLength(2);
});

it("keeps a message back that is posted while the Stop is on its way", async () => {
  const abort = fx.fake.abort.bind(fx.fake);
  vi.spyOn(fx.fake, "abort").mockImplementationOnce(async (args) => {
    await post("late");
    return abort(args);
  });
  await fx.nodes.sessions.stopRun(fx.headId);
  await pause();
  expect(texts()).toEqual(["go"]);
  expect(stateOf()).toBe("aborted");
  await say("next");
  expect(texts()).toEqual(["go", "text late\n\nnext"]);
});

it("sends the message after the turn an interrupt started", async () => {
  await post("one");
  await say("now", "interrupt");
  await pause();
  expect(texts()).toEqual(["go", "now"]);
  release();
  await eventually(() => expect(texts()).toEqual(["go", "now", "text one"]));
});

it("sends the message when the turn's process stops", async () => {
  await post("one");
  await fx.fake.cut({ sessionId: sessionOf(), by: "process" });
  await eventually(() => expect(texts()).toEqual(["go", "text one"]));
});

it("does not hand over a message when a turn starts after the check", async () => {
  vi.spyOn(fx.nodes.sessions, "isInTurn").mockResolvedValueOnce(false);
  await post("one");
  await fx.nodes.sessions.stopRun(fx.headId);
  await say("next");
  expect(texts()).toEqual(["go", "text one\n\nnext"]);
});

it("does not send again at once when a delivery fails and ends a turn", async () => {
  release();
  await eventually(() => expect(stateOf()).toBe("completed"));
  const deliver = vi.spyOn(fx.fake, "deliver").mockImplementation(async () => {
    fx.nodes.scheduler.wentQuiet(fx.headId);
    throw new Error("The host did not start.");
  });
  await post("one");
  await pause();
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(fx.nodes.outbox.isPending(fx.headId)).toBe(true);
});

it("sends the message after a restart, also when the restart comes after a Stop", async () => {
  await post("one");
  await fx.nodes.stop();
  const second = await fx.restart();
  second.nodes.start();
  await eventually(() => expect(texts()).toEqual(["go", "text one"]));

  await post("two", second.nodes);
  await second.nodes.sessions.stopRun(fx.headId);
  await second.nodes.stop();
  const third = await fx.restart();
  third.nodes.start();
  await pause();
  expect(texts()).toEqual(["go", "text one"]);
  await post("three", third.nodes);
  expect(texts().at(-1)).toBe("text two\n\ntext three");
});

it("waits for a turn that outlived the server", async () => {
  await post("one");
  await fx.nodes.stop();
  const after = await fx.restart();
  // The fake drops its turns on a restart, so the new one runs its own.
  await after.nodes.sessions.ensureSession(fx.headId);
  await after.fake.deliver({
    sessionId: sessionOf(),
    requestId: RequestIdSchema.parse("still-running"),
    parts: [{ type: "text", markdown: "still running" }],
    whenBusy: "followUp",
  });
  after.nodes.start();
  await pause();
  expect(texts()).toEqual(["go", "still running"]);
  release(after.fake);
  await eventually(() => expect(texts().at(-1)).toBe("text one"));
});

it("does not finish a child or remind it while a message waits for it", async () => {
  fx.fake.script([HOLD]);
  await callTool(fx, {
    threadId: fx.headId,
    name: "propose_children",
    callId: "propose",
    input: { children: [{ title: "a", brief: "Do a.", mode: "build" }] },
  });
  const child = fx.records.listThreads({ treeId: fx.headId }).find(({ title }) => title === "a");
  if (child === undefined) throw new Error("no child");
  await eventually(() => expect(texts(child.id)).toHaveLength(1));
  await callTool(fx, {
    threadId: child.id,
    name: "report",
    callId: "report",
    input: { result: "done", text: "Done." },
  });
  fx.fake.script([HOLD]);
  fx.nodes.outbox.post({ key: "more", threadId: child.id, text: "One more thing" });
  await fx.nodes.outbox.flush(fx.headId);
  expect(fx.nodes.outbox.isPending(child.id)).toBe(true);
  release(fx.fake, child.id);
  await eventually(() => expect(texts(child.id)).toHaveLength(2));
  await pause();
  expect(texts(child.id).at(-1)).toBe("One more thing");
  expect(fx.records.getThread(child.id)?.lifecycle).toBe("active");
  release(fx.fake, child.id);
  await eventually(() => expect(fx.records.getThread(child.id)?.lifecycle).toBe("completed"));
});
