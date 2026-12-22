/** What a server restart keeps of a session that is working. The pi host outlives the server. */
import { afterAll, expect, it, vi } from "vitest";
import { EventLog } from "../../port/event-log";
import { RequestIdSchema } from "../../port/ids";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000 });
afterAll(disposePiFixtures, 60_000);

it("a turn that runs over a restart keeps the turn id its sender got (F52)", async () => {
  const fixture = piContractFixture();
  const before = fixture.harness;
  const started = await before.start({ cwd: fixture.cwd, systemPrompt: "Be brief.", tools: [] });
  if (!started.ok) throw new Error(started.error.reason);
  const sessionId = started.value;
  fixture.script([
    {
      steps: [{ kind: "text", text: "before" }, { kind: "hold" }, { kind: "text", text: "after" }],
      usage: null,
    },
  ]);
  const requestId = RequestIdSchema.parse("r1");
  const firstLog = new EventLog({ harness: before, sessionId });
  const delivered = await before.deliver({
    sessionId,
    requestId,
    parts: [{ type: "text", markdown: "go" }],
    whenBusy: "followUp",
  });
  if (!delivered.ok || delivered.value.kind !== "started") throw new Error("no turn started");
  const { turnId } = delivered.value;
  await firstLog.waitFor("textDelta");

  const after = await fixture.restart();
  expect(await after.attach({ sessionId, tools: [] })).toMatchObject({ ok: true });
  expect(await after.activity({ sessionId })).toEqual({
    ok: true,
    value: { kind: "running", turnId },
  });
  const log = new EventLog({ harness: after, sessionId });
  fixture.release({ sessionId });
  expect(await log.waitFor("turnEnded")).toMatchObject({ turnId, outcome: { kind: "completed" } });
  const turnIds = log.events.flatMap((event) => ("turnId" in event ? [event.turnId] : []));
  expect(new Set(turnIds)).toEqual(new Set([turnId]));
  expect(log.ofType("turnEnded")).toHaveLength(1);
});
