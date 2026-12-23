/** Slash commands an extension registers: what a message to one does to the session's turns. */
import { afterAll, expect, it, vi } from "vitest";
import { writesIn } from "../../port/contract-fixture";
import { EventLog } from "../../port/event-log";
import type { WhenBusy } from "@pi-canopy/shared/transcript/composer";
import type { Harness } from "../../port/harness";
import { AskIdSchema, RequestIdSchema, type SessionId } from "../../port/ids";
import { COMMANDS } from "./contract-extension";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000 });
afterAll(disposePiFixtures, 60_000);

const IDLE = { ok: true, value: { kind: "idle" } };
const HANDLED = { ok: true, value: { kind: "handled" } };

async function open() {
  const fixture = piContractFixture();
  const { harness, cwd } = fixture;
  const started = await harness.start({
    cwd,
    systemPrompt: "",
    tools: [],
    guard: writesIn(cwd),
    process: "shared",
  });
  if (!started.ok) throw new Error(started.error.reason);
  const sessionId = started.value;
  return { fixture, harness, sessionId, log: new EventLog({ harness, sessionId }) };
}

function send(
  harness: Harness,
  message: { sessionId: SessionId; id: string; text: string; whenBusy?: WhenBusy },
) {
  return harness.deliver({
    sessionId: message.sessionId,
    requestId: RequestIdSchema.parse(message.id),
    parts: [{ type: "text", markdown: message.text }],
    whenBusy: message.whenBusy ?? "followUp",
  });
}

async function answer(harness: Harness, sessionId: SessionId, askId: string, text: string) {
  const { nativeAsks } = harness.capabilities;
  if (!nativeAsks.on) throw new Error("nativeAsks is off");
  return nativeAsks.answerAsk({ sessionId, askId: AskIdSchema.parse(askId), answer: text });
}

it("a command that starts no run leaves no turn, and the next message gets its own", async () => {
  const { harness, sessionId, log } = await open();
  expect(await send(harness, { sessionId, id: "r1", text: `/${COMMANDS.quiet} hi` })).toEqual(
    HANDLED,
  );
  expect(await harness.activity({ sessionId })).toEqual(IDLE);
  expect(log.events).toEqual([]);

  expect(await send(harness, { sessionId, id: "r2", text: "hello" })).toMatchObject({
    value: { kind: "started" },
  });
  await log.waitFor("turnEnded");
  expect(log.ofType("userMessage").map(({ requestId }) => requestId)).toEqual(["r2"]);
});

it("a command sent to a running turn does not take the next message's place", async () => {
  const { fixture, harness, sessionId, log } = await open();
  fixture.script([{ steps: [{ kind: "hold" }, { kind: "text", text: "one" }], usage: null }]);
  await send(harness, { sessionId, id: "r1", text: "first" });
  await log.waitFor("replyStarted");
  expect(await send(harness, { sessionId, id: "r2", text: `/${COMMANDS.quiet} x` })).toEqual(
    HANDLED,
  );
  await send(harness, { sessionId, id: "r3", text: "/skill:unknown go" });
  fixture.release({ sessionId });
  await log.waitFor("userMessage", ({ requestId }) => requestId === "r3");
  await log.waitFor("turnEnded", () => log.ofType("turnEnded").length === 2);
  expect(log.ofType("userMessage").map(({ requestId }) => requestId)).toEqual(["r1", "r3"]);
});

it("a message that starts with a path is a plain message", async () => {
  const { harness, sessionId, log } = await open();
  await send(harness, { sessionId, id: "r1", text: "/src/a.ts is broken" });
  await log.waitFor("turnEnded");
  expect(log.ofType("userMessage").map(({ requestId }) => requestId)).toEqual(["r1"]);
});

it("the run a command starts is a turn like any other", async () => {
  const { harness, sessionId, log } = await open();
  await send(harness, { sessionId, id: "r1", text: `/${COMMANDS.run} from the command` });
  const { outcome, turnId } = await log.waitFor("turnEnded");
  expect(outcome).toEqual({ kind: "completed" });
  expect(log.ofType("turnStarted").map((event) => event.turnId)).toEqual([turnId]);
  expect(log.ofType("userMessage").map(({ parts }) => parts)).toEqual([
    [{ type: "text", markdown: "from the command" }],
  ]);
  expect(log.ofType("replyEnded")).toHaveLength(1);
  expect(await harness.activity({ sessionId })).toEqual(IDLE);
});

it("a command can ask, and the message to it does not wait for the answer", async () => {
  const { harness, sessionId, log } = await open();
  const sent = await send(harness, { sessionId, id: "r1", text: `/${COMMANDS.ask}` });
  const { askId, turnId } = await log.waitFor("askRequested");
  expect(sent).toEqual({ ok: true, value: { kind: "started", turnId } });
  expect(await harness.activity({ sessionId })).toEqual({
    ok: true,
    value: { kind: "running", turnId },
  });
  expect(await answer(harness, sessionId, askId, "two")).toMatchObject({ ok: true });
  expect(await log.waitFor("turnEnded")).toMatchObject({ turnId, outcome: { kind: "completed" } });
  expect(await harness.activity({ sessionId })).toEqual(IDLE);
});

it("stopping a command that asks ends its turn as stopped", async () => {
  const { harness, sessionId, log } = await open();
  await send(harness, { sessionId, id: "r1", text: `/${COMMANDS.ask}` });
  await log.waitFor("askRequested");
  expect(await harness.abort({ sessionId })).toMatchObject({ ok: true });
  expect((await log.waitFor("turnEnded")).outcome).toEqual({ kind: "aborted" });
  expect(await harness.activity({ sessionId })).toEqual(IDLE);
});

it("a command that asks over a server restart still ends its turn", async () => {
  const { fixture, harness: before, sessionId, log: first } = await open();
  await send(before, { sessionId, id: "r1", text: `/${COMMANDS.ask}` });
  const { askId, turnId } = await first.waitFor("askRequested");
  const harness = await fixture.restart();
  await harness.attach({
    sessionId,
    tools: [],
    guard: writesIn(fixture.cwd),
    process: "shared",
  });
  const log = new EventLog({ harness, sessionId });
  expect(await answer(harness, sessionId, askId, "one")).toMatchObject({ ok: true });
  expect(await log.waitFor("turnEnded")).toMatchObject({ turnId, outcome: { kind: "completed" } });
  expect(await harness.activity({ sessionId })).toEqual(IDLE);
});

it("lists the commands a message can run", async () => {
  const { harness, sessionId } = await open();
  const listed = await harness.commands({ sessionId });
  expect(listed.ok && listed.value).toContainEqual({
    name: COMMANDS.quiet,
    description: "Notes its arguments.",
    source: "extension",
  });
});
