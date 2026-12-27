/** The user's Stop wins over the message that lets a cut turn go on, wherever that message is. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedStep, ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { callTool, createNodeFixture, messagesTo, type NodeFixture } from "./node-testing";

const HOLD: ScriptedTurn = { steps: [{ kind: "hold" } satisfies ScriptedStep], usage: null };
const GO_ON = "Go on where you were";

let fx: NodeFixture;
let child: string;
beforeEach(async () => {
  fx = await createNodeFixture();
  fx.fake.script(Array.from({ length: 6 }, () => HOLD));
  await callTool(fx, {
    threadId: fx.headId,
    name: "propose_children",
    callId: "propose",
    input: { children: [{ title: "a", brief: "Do a.", mode: "build" }] },
  });
  child =
    fx.records.listThreads({ treeId: fx.headId }).find(({ title }) => title === "a")?.id ?? "";
  await vi.waitUntil(() => stateOf() === "running", { timeout: 5000 });
});
afterEach(() => fx.close());

const eventually = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
const stateOf = () => fx.records.getThread(child)?.lastTurn?.state.kind;
const resumes = () => messagesTo(fx, child).filter((text) => text.includes(GO_ON));
const pause = () => new Promise((resolve) => setTimeout(resolve, 100));

function sessionOf() {
  const sessionId = fx.records.getThread(child)?.sessionId;
  if (sessionId === null || sessionId === undefined) throw new Error("no session");
  return sessionId;
}
const stopProcess = () => fx.fake.cut({ sessionId: sessionOf(), by: "process" });

/** Something that waits until the test opens it. */
function gate() {
  const opened = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  return {
    open: () => opened.resolve(),
    reached: reached.promise,
    async pass() {
      reached.resolve();
      await opened.promise;
    },
  };
}

/** Holds up the tree's messages, so the resume stays posted. */
function holdLine() {
  const line = gate();
  const free = fx.nodes.outbox.between(fx.headId, line.pass);
  return async () => {
    line.open();
    await free;
  };
}

/** As after the user's Stop of any turn: no new message, no reminder, nothing to the parent. */
async function expectStopped(nodes = fx.nodes): Promise<void> {
  nodes.scheduler.kick(fx.headId);
  await pause();
  await nodes.outbox.flush(fx.headId);
  await pause();
  expect(stateOf()).toBe("aborted");
  expect(fx.records.getThread(child)?.lastTurn?.resumes).toBeUndefined();
  expect(nodes.notes.count(child, "aborted")).toBe(1);
  expect(nodes.outbox.isPending(child)).toBe(false);
  expect(messagesTo(fx, fx.headId)).toEqual([]);
}

describe("a resume that is posted", () => {
  it("is taken back by Stop, and stays so after a restart", async () => {
    const release = holdLine();
    await stopProcess();
    expect(fx.nodes.outbox.isPending(child)).toBe(true);
    await fx.nodes.sessions.stopRun(child);
    expect(stateOf()).toBe("aborted");
    await release();
    await expectStopped();
    expect(messagesTo(fx, child)).toHaveLength(1);

    await fx.nodes.stop();
    const after = await fx.restart();
    after.nodes.start();
    await expectStopped(after.nodes);
    expect(messagesTo(fx, child)).toHaveLength(1);
  });

  it("goes alone: the other messages to the node still arrive", async () => {
    const release = holdLine();
    await stopProcess();
    fx.nodes.outbox.post({ key: "ask-user:1", threadId: child, text: "the user's answer" });
    fx.nodes.outbox.post({ key: "edit:1", threadId: child, text: "a new brief" });
    await fx.nodes.sessions.stopRun(child);
    await release();
    await fx.nodes.outbox.flush(fx.headId);
    await eventually(() => {
      fx.fake.release({ sessionId: sessionOf() });
      expect(messagesTo(fx, child).join("\n")).toContain("a new brief");
    });
    expect(messagesTo(fx, child).join("\n")).toContain("the user's answer");
    expect(resumes()).toEqual([]);
  });

  it("does not fire when the node was archived and comes back", async () => {
    const release = holdLine();
    await stopProcess();
    fx.records.updateThread({ id: child, patch: { archived: true } });
    await fx.nodes.sessions.stopRun(child);
    await release();
    fx.records.updateThread({ id: child, patch: { archived: false } });
    fx.nodes.scheduler.kick(fx.headId);
    await pause();
    expect(messagesTo(fx, child)).toHaveLength(1);

    await fx.nodes.stop();
    const after = await fx.restart();
    after.nodes.start();
    await pause();
    expect(messagesTo(fx, child)).toHaveLength(1);
  });
});

describe("a resume on its way", () => {
  it("is not sent when Stop comes while the session wakes", async () => {
    const waking = gate();
    const { sessionForTurn } = fx.nodes.sessions;
    vi.spyOn(fx.nodes.sessions, "sessionForTurn").mockImplementation(async (id) => {
      await waking.pass();
      return sessionForTurn(id);
    });
    await stopProcess();
    await waking.reached;
    await fx.nodes.sessions.stopRun(child);
    expect(stateOf()).toBe("aborted");
    waking.open();
    await expectStopped();
    expect(messagesTo(fx, child)).toHaveLength(1);
  });

  it("has its turn aborted when the harness already took it", async () => {
    const taking = gate();
    const deliver = fx.fake.deliver.bind(fx.fake);
    vi.spyOn(fx.fake, "deliver").mockImplementation(async (delivery) => {
      await taking.pass();
      return deliver(delivery);
    });
    const states: (string | undefined)[] = [];
    await stopProcess();
    await taking.reached;
    await fx.nodes.sessions.stopRun(child);
    fx.records.onChange(() => states.push(stateOf()));
    taking.open();
    await eventually(() => expect(resumes()).toHaveLength(1));
    await expectStopped();
    expect(await fx.fake.activity({ sessionId: sessionOf() })).toMatchObject({
      value: { kind: "idle" },
    });
    // A server that stops here finds no open turn to resume.
    expect(new Set(states)).toEqual(new Set(["aborted"]));
  });

  it("tells nobody when the harness cannot take it after Stop", async () => {
    const taking = gate();
    vi.spyOn(fx.fake, "deliver").mockImplementation(async () => {
      await taking.pass();
      throw new Error("The host did not start.");
    });
    await stopProcess();
    await taking.reached;
    await fx.nodes.sessions.stopRun(child);
    taking.open();
    await expectStopped();
    expect(messagesTo(fx, child)).toHaveLength(1);
  });
});

it("Stop wins when the process stops before the run is aborted", async () => {
  vi.spyOn(fx.fake, "abort").mockImplementationOnce(async () => {
    await stopProcess();
    return { ok: true, value: undefined };
  });
  await fx.nodes.sessions.stopRun(child);
  await expectStopped();
  expect(messagesTo(fx, child)).toHaveLength(1);
});

describe("after a server restart", () => {
  it("does not resume a node stopped while the server looks for cut turns", async () => {
    await fx.nodes.stop();
    const after = await fx.restart();
    const reading = gate();
    const transcript = after.fake.transcript.bind(after.fake);
    vi.spyOn(after.fake, "transcript").mockImplementation(async (args) => {
      await reading.pass();
      return transcript(args);
    });
    after.nodes.start();
    await reading.reached;
    await after.nodes.sessions.stopRun(child);
    reading.open();
    await expectStopped(after.nodes);
    expect(messagesTo(fx, child)).toHaveLength(1);
  });

  it("does not resume a node whose running turn ended because it was archived", async () => {
    fx.records.updateThread({ id: child, patch: { archived: true } });
    await fx.nodes.sessions.stopRun(child);
    fx.records.updateThread({ id: child, patch: { archived: false } });
    await fx.nodes.stop();
    const after = await fx.restart();
    after.nodes.start();
    await pause();
    await after.nodes.outbox.flush(fx.headId);
    expect(messagesTo(fx, child)).toHaveLength(1);
  });
});
