/** What the contract suite cannot see of a pi compaction: calls made while it runs, and a refusal. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { EventLog } from "../../port/event-log";
import { RequestIdSchema } from "../../port/ids";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000 });
afterAll(disposePiFixtures, 60_000);

async function open() {
  const fixture = piContractFixture();
  const { harness, cwd } = fixture;
  const started = await harness.start({ cwd, systemPrompt: "", tools: [] });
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
  return { fixture, sessionId, log, say, compact: () => compact.compact({ sessionId }) };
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

  const compacting = compact();
  await vi.waitFor(() => expect(existsSync(join(fixture.root, "script", "held"))).toBe(true), {
    timeout: 10_000,
  });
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

it("a session with nothing to compact says so, and still takes a message", async () => {
  const { log, say, compact } = await open();
  expect(await compact()).toEqual({
    ok: false,
    error: { kind: "compact_failed", reason: expect.stringContaining("Nothing to compact") },
  });
  await say("first");
  expect((await log.waitFor("turnEnded")).outcome).toEqual({ kind: "completed" });
});
