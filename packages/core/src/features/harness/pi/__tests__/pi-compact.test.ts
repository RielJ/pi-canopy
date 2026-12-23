/** What the contract suite cannot see of a pi compaction: calls made while it runs, and a refusal. */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { EventLog } from "../../port/event-log";
import { writesIn } from "../../port/contract-fixture";
import { RequestIdSchema } from "../../port/ids";
import { PiHarness } from "../pi-harness";
import { decodeSessionId } from "../session-id";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000 });
afterAll(disposePiFixtures, 60_000);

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
  const { compact } = harness.capabilities;
  if (!compact.on) throw new Error("compact is off");
  const log = new EventLog({ harness, sessionId });
  const say = (text: string) =>
    harness.deliver({
      sessionId,
      requestId: RequestIdSchema.parse(text),
      parts: [{ type: "text", markdown: text }],
      whenBusy: "followUp",
    });
  return {
    fixture,
    sessionId,
    log,
    say,
    compact: (more: { instructions?: string } = {}) =>
      compact.compact({ sessionId, requestId: RequestIdSchema.parse(randomUUID()), ...more }),
  };
}

it("a message sent during a compaction runs after it, and a second compaction is busy", async () => {
  const { fixture, sessionId, log, say, compact } = await open();
  fixture.script([
    { steps: [{ kind: "text", text: "one" }], usage: null },
    { steps: [{ kind: "hold" }, { kind: "text", text: "the summary" }], usage: null },
    { steps: [{ kind: "text", text: "two" }], usage: null },
  ]);
  await say("first");
  await log.waitFor("turnEnded");

  const compacting = compact({ instructions: "Keep the zebra paths." });
  await vi.waitFor(() => expect(existsSync(join(fixture.root, "script", "held"))).toBe(true), {
    timeout: 10_000,
  });
  // pi put the instructions in its request for the summary.
  expect(readFileSync(join(fixture.root, "script", "last-request"), "utf8")).toContain(
    "Keep the zebra paths.",
  );
  expect(await compact()).toEqual({ ok: false, error: { kind: "busy" } });
  const second = say("second");
  fixture.release({ sessionId });
  expect(await compacting).toEqual({ ok: true, value: undefined });

  const delivered = await second;
  if (!delivered.ok || delivered.value.kind !== "started") throw new Error("not started");
  const { turnId } = delivered.value;
  const ended = await log.waitFor("turnEnded", (event) => event.turnId === turnId);
  expect(ended.outcome).toEqual({ kind: "completed" });
  const transcript = await fixture.harness.transcript({ sessionId });
  if (!transcript.ok) throw new Error(transcript.error.kind);
  expect(transcript.value.map((entry) => entry.kind)).toEqual([
    "user",
    "assistant",
    "notice",
    "user",
    "assistant",
  ]);
});

it("a message sent after a server restart waits for the compaction, and runs once", async () => {
  const { fixture, sessionId, log, say, compact } = await open();
  fixture.script([{ steps: [{ kind: "text", text: "one" }], usage: null }]);
  await say("first");
  await log.waitFor("turnEnded");
  fixture.holdCompaction();
  const interrupted = compact();
  await vi.waitFor(() => expect(existsSync(join(fixture.root, "script", "held"))).toBe(true), {
    timeout: 10_000,
  });

  const harness = await fixture.restart();
  expect((await interrupted).ok).toBe(false);
  expect(
    await harness.attach({ sessionId, tools: [], guard: writesIn("/repo"), process: "shared" }),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  expect(await harness.activity({ sessionId })).toEqual({
    ok: true,
    value: { kind: "compacting" },
  });
  const after = new EventLog({ harness, sessionId });
  const second = {
    sessionId,
    requestId: RequestIdSchema.parse("second"),
    parts: [{ type: "text" as const, markdown: "second" }],
    whenBusy: "followUp" as const,
  };
  const delivery = harness.deliver(second);
  // Long enough for pi to have refused it.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(after.events).toEqual([]);
  fixture.release({ sessionId });
  expect(await delivery).toMatchObject({ ok: true, value: { kind: "started" } });
  expect((await after.waitFor("turnEnded")).outcome).toEqual({ kind: "completed" });
  expect(after.events[0]?.type).toBe("compactionEnded");
  expect(await harness.deliver(second)).toEqual({ ok: true, value: { kind: "duplicate" } });
  expect(after.ofType("turnStarted")).toHaveLength(1);
});

it("a compaction ends when its host dies", async () => {
  const { fixture, sessionId, log, say, compact } = await open();
  fixture.script([{ steps: [{ kind: "text", text: "one" }], usage: null }]);
  await say("first");
  await log.waitFor("turnEnded");
  fixture.holdCompaction();
  const compacting = compact();
  await vi.waitFor(() => expect(existsSync(join(fixture.root, "script", "held"))).toBe(true), {
    timeout: 10_000,
  });
  if (!(fixture.harness instanceof PiHarness)) throw new Error("not the pi harness");
  const hosts = await fixture.harness.terminalAccess().hosts();
  const pid = hosts.hostFor(decodeSessionId(sessionId)?.key ?? "")?.record.pid;
  if (pid === undefined) throw new Error("no host");
  process.kill(pid, "SIGKILL");
  await log.waitFor("compactionEnded");
  expect(await compacting).toMatchObject({ ok: false, error: { kind: "compact_failed" } });
  expect(await fixture.harness.activity({ sessionId })).toEqual({
    ok: true,
    value: { kind: "idle" },
  });
});

it("a session with nothing to compact says so, and still takes a message", async () => {
  const { log, say, compact } = await open();
  expect(await compact()).toEqual({
    ok: false,
    error: { kind: "compact_failed", reason: expect.stringContaining("Nothing to compact") },
  });
  await say("first");
  expect((await log.waitFor("turnEnded")).outcome).toEqual({ kind: "completed" });
});
