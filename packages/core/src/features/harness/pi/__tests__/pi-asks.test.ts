/** A pi extension's dialogs as asks (F96): what the contract suite cannot see. */
import { afterAll, expect, it, vi } from "vitest";
import { EventLog } from "../../port/event-log";
import type { Harness } from "../../port/harness";
import { writesIn } from "../../port/contract-fixture";
import { AskIdSchema, RequestIdSchema, type SessionId } from "../../port/ids";
import { ASK_TOOL, type AskDialog } from "./contract-extension";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000 });
afterAll(disposePiFixtures, 60_000);

const NOT_PENDING = { ok: false, error: { kind: "not_pending" } };
const TAKEN = { ok: true, value: undefined };

/** A session whose running turn has opened `dialogs`, all at once. */
async function ask(dialogs: readonly AskDialog[]) {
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
  const log = new EventLog({ harness, sessionId });
  fixture.script([
    {
      steps: [
        {
          kind: "toolCall",
          name: ASK_TOOL,
          toolKind: "other",
          paths: [],
          args: { dialogs: [...dialogs] },
          output: "",
        },
        { kind: "text", text: "done" },
      ],
      usage: null,
    },
  ]);
  await harness.deliver({
    sessionId,
    requestId: RequestIdSchema.parse("r1"),
    parts: [{ type: "text", markdown: "ask" }],
    whenBusy: "followUp",
  });
  const asks = await Promise.all(
    dialogs.map(({ title }) =>
      log.waitFor("askRequested", ({ question }) => question.startsWith(title)),
    ),
  );
  return { fixture, harness, sessionId, log, asks };
}

function answerer(harness: Harness, sessionId: SessionId) {
  const { nativeAsks } = harness.capabilities;
  if (!nativeAsks.on) throw new Error("nativeAsks is off");
  return (askId: string, answer: string | null) =>
    nativeAsks.answerAsk({ sessionId, askId: AskIdSchema.parse(askId), answer });
}

/** What the extension's dialogs resolved with. */
async function resolved(log: EventLog): Promise<unknown> {
  const { call } = await log.waitFor("toolCallEnded");
  expect((await log.waitFor("turnEnded")).outcome).toEqual({ kind: "completed" });
  return JSON.parse(call.result?.text ?? "");
}

it("each dialog open at once gets its own answer, in its own type", async () => {
  const { harness, sessionId, log, asks } = await ask([
    { kind: "select", title: "Color", options: ["red", "blue"] },
    { kind: "confirm", title: "Delete", message: "Really?" },
    { kind: "input", title: "Name", placeholder: "a branch" },
    { kind: "editor", title: "Edit", prefill: "old text" },
    { kind: "input", title: "Declined" },
  ]);
  expect(asks.map(({ question, options }) => ({ question, options }))).toEqual([
    { question: "Color", options: ["red", "blue"] },
    { question: "Delete\n\nReally?", options: ["Yes", "No"] },
    { question: "Name\n\n(a branch)", options: [] },
    { question: "Edit\n\nCurrent text:\n\nold text", options: [] },
    { question: "Declined", options: [] },
  ]);
  const answer = answerer(harness, sessionId);
  const answers = ["blue", "Yes", "main", "new text", null];
  // Last first, so an answer that went to the oldest dialog would show.
  for (const [index, { askId }] of [...asks.entries()].reverse()) {
    expect(await answer(askId, answers[index] ?? null)).toEqual(TAKEN);
  }
  expect(await resolved(log)).toEqual(["blue", true, "main", "new text", null]);
});

it("an answer after the dialog timed out is not taken, and the turn goes on", async () => {
  const { harness, sessionId, log, asks } = await ask([
    { kind: "select", title: "Color", options: ["red"], timeout: 300 },
  ]);
  expect(await resolved(log)).toEqual([null]);
  expect(await answerer(harness, sessionId)(asks[0]?.askId ?? "", "red")).toEqual(NOT_PENDING);
});

it("a dialog open over a server restart keeps its id and takes the answer", async () => {
  const { fixture, sessionId, asks } = await ask([
    { kind: "confirm", title: "First", message: "" },
    { kind: "input", title: "Second" },
  ]);
  const [first, second] = asks;
  if (first === undefined || second === undefined) throw new Error("no asks");
  const harness = await fixture.restart();
  const answer = answerer(harness, sessionId);
  // The user can answer the card before anything attached the session.
  expect(await answer(first.askId, "Yes")).toEqual(TAKEN);
  expect(await answer(first.askId, "Yes")).toEqual(NOT_PENDING);

  expect(
    await harness.attach({ sessionId, tools: [], guard: writesIn("/repo"), process: "shared" }),
  ).toEqual(TAKEN);
  expect(await harness.activity({ sessionId })).toEqual({
    ok: true,
    value: { kind: "running", turnId: second.turnId },
  });
  const log = new EventLog({ harness, sessionId });
  expect(await log.waitFor("askRequested")).toEqual(second);
  expect(await answer(second.askId, "main")).toEqual(TAKEN);
  expect((await log.waitFor("turnEnded")).turnId).toBe(second.turnId);
  expect(await resolved(log)).toEqual([true, "main"]);
  expect(log.ofType("askRequested")).toEqual([second]);
});
