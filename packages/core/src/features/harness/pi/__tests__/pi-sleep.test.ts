/** What the contract suite cannot see of a pi sleep: the host process, and what holds one awake. */
import { afterAll, expect, it, vi } from "vitest";
import { writesIn } from "../../port/contract-fixture";
import { EventLog } from "../../port/event-log";
import type { SessionProcess } from "../../port/harness";
import { RequestIdSchema, type SessionId } from "../../port/ids";
import { PiHarness } from "../pi-harness";
import { decodeSessionId } from "../session-id";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000 });
afterAll(disposePiFixtures, 60_000);

function setup() {
  const fixture = piContractFixture();
  const { harness, cwd } = fixture;
  if (!(harness instanceof PiHarness)) throw new Error("not the pi harness");
  const start = async (process: SessionProcess): Promise<SessionId> => {
    const started = await harness.start({
      cwd,
      systemPrompt: "Be brief.",
      tools: [],
      guard: writesIn(cwd),
      process,
    });
    if (!started.ok) throw new Error(started.error.reason);
    return started.value;
  };
  const pidOf = async (sessionId: SessionId) => {
    const hosts = await harness.terminalAccess().hosts();
    return hosts.hostFor(decodeSessionId(sessionId)?.key ?? "")?.record.pid;
  };
  const say = (sessionId: SessionId, requestId: string, text: string) => {
    fixture.script([{ steps: [{ kind: "text", text: `re: ${text}` }], usage: null }]);
    return harness.deliver({
      sessionId,
      requestId: RequestIdSchema.parse(requestId),
      parts: [{ type: "text", markdown: text }],
      whenBusy: "followUp",
    });
  };
  return { fixture, harness, start, pidOf, say };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

it("a session with a process of its own ends it when it sleeps, and answers after", async () => {
  const { harness, start, pidOf, say } = setup();
  const sessionId = await start("own");
  const log = new EventLog({ harness, sessionId });
  await say(sessionId, "r1", "one");
  await log.waitFor("turnEnded");
  const pid = await pidOf(sessionId);
  if (pid === undefined) throw new Error("no host");

  expect(await harness.sleep({ sessionId })).toEqual({ ok: true, value: undefined });
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 10_000 });
  expect((await harness.transcript({ sessionId })).ok).toBe(true);
  expect(await pidOf(sessionId)).toBeUndefined();

  const woken = await say(sessionId, "r2", "two");
  if (!woken.ok || woken.value.kind !== "started") throw new Error("no turn started");
  const { turnId } = woken.value;
  await log.waitFor("turnEnded", (event) => event.turnId === turnId);
  const next = await pidOf(sessionId);
  expect(next).toBeDefined();
  expect(next).not.toBe(pid);
  const transcript = await harness.transcript({ sessionId });
  expect(transcript.ok && transcript.value.map((entry) => entry.kind)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
  ]);
});

it("a sleep leaves the other sessions of a shared process alone", async () => {
  const { harness, start, pidOf } = setup();
  const [one, two] = [await start("shared"), await start("shared")];
  const pid = await pidOf(two);
  expect(await pidOf(one)).toBe(pid);
  expect((await harness.sleep({ sessionId: one })).ok).toBe(true);
  expect(await pidOf(one)).toBeUndefined();
  expect(await pidOf(two)).toBe(pid);
});
