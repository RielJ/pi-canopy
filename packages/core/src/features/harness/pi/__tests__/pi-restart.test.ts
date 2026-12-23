/** What a server restart keeps of a session that is working. The pi host outlives the server. */
import { afterAll, expect, it, vi } from "vitest";
import { EventLog } from "../../port/event-log";
import type { CanopyTool } from "../../port/harness";
import { writesIn } from "../../port/contract-fixture";
import { RequestIdSchema } from "../../port/ids";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000 });
afterAll(disposePiFixtures, 60_000);

it("a turn that runs over a restart keeps the turn id its sender got (F52)", async () => {
  const fixture = piContractFixture();
  const before = fixture.harness;
  const started = await before.start({
    cwd: fixture.cwd,
    systemPrompt: "Be brief.",
    tools: [],
    guard: writesIn(fixture.cwd),
    process: "shared",
  });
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
  expect(
    await after.attach({ sessionId, tools: [], guard: writesIn(fixture.cwd), process: "shared" }),
  ).toMatchObject({
    ok: true,
  });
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

it("a canopy tool called before the new server attached the session runs once it did", async () => {
  const fixture = piContractFixture();
  const ran: string[] = [];
  const note: CanopyTool = {
    name: "note",
    description: "Takes a note.",
    parameters: { type: "object", properties: {} },
    async execute({ callId }) {
      ran.push(callId);
      return { kind: "ok", text: "noted" };
    },
  };
  const before = fixture.harness;
  const started = await before.start({
    cwd: fixture.cwd,
    systemPrompt: "Be brief.",
    tools: [note],
    guard: writesIn(fixture.cwd),
    process: "shared",
  });
  if (!started.ok) throw new Error(started.error.reason);
  const sessionId = started.value;
  fixture.script([
    {
      steps: [
        { kind: "text", text: "before" },
        { kind: "hold" },
        { kind: "toolCall", name: "note", toolKind: "other", paths: [], args: {}, output: "" },
      ],
      usage: null,
    },
  ]);
  const firstLog = new EventLog({ harness: before, sessionId });
  await before.deliver({
    sessionId,
    requestId: RequestIdSchema.parse("r1"),
    parts: [{ type: "text", markdown: "go" }],
    whenBusy: "followUp",
  });
  await firstLog.waitFor("textDelta");

  const after = await fixture.restart();
  // Connects to the host. Nobody owns the session yet.
  expect(await after.isHeld({ sessionId })).toBe(true);
  fixture.release({ sessionId });
  const transcript = async () => JSON.stringify(await after.transcript({ sessionId }));
  await vi.waitFor(async () => expect(await transcript()).toContain('"name":"note"'), 20_000);

  expect(
    await after.attach({
      sessionId,
      tools: [note],
      guard: writesIn(fixture.cwd),
      process: "shared",
    }),
  ).toMatchObject({ ok: true });
  await vi.waitFor(async () => expect(await transcript()).toContain("noted"), 20_000);
  expect(ran).toHaveLength(1);
});
