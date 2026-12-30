/** What a server restart keeps of a session that is working. The pi host outlives the server. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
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

it("a command left running is known when its turn ends, after a restart, and until it ends", async () => {
  const fixture = piContractFixture({ realTools: true });
  const before = fixture.harness;
  const guard = writesIn(fixture.cwd);
  const started = await before.start({
    cwd: fixture.cwd,
    systemPrompt: "Be brief.",
    tools: [],
    guard,
    process: "shared",
  });
  if (!started.ok) throw new Error(started.error.reason);
  const sessionId = started.value;
  const args = { command: "sleep 60 >/dev/null 2>&1 & echo $! > pid" };
  fixture.script([
    {
      steps: [{ kind: "toolCall", name: "bash", toolKind: "shell", paths: [], args, output: "" }],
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
  await firstLog.waitFor("turnEnded");
  const [startedAt] = before.commandStarts({ sessionId });
  if (startedAt === undefined) throw new Error("the command is not known");
  // The turn's own events say it already.
  expect(firstLog.ofType("commandsChanged")).toHaveLength(0);

  const after = await fixture.restart();
  await after.attach({ sessionId, tools: [], guard, process: "shared" });
  const log = new EventLog({ harness: after, sessionId });
  const [again] = after.commandStarts({ sessionId });
  expect(Math.abs((again ?? 0) - startedAt)).toBeLessThan(1000);
  process.kill(Number(readFileSync(join(fixture.cwd, "pid"), "utf8")));
  await log.waitFor("commandsChanged");
  expect(after.commandStarts({ sessionId })).toEqual([]);
});

it("an idle session gets the new server's tools and process with its next message (F238, F239)", async () => {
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
  const guard = writesIn(fixture.cwd);
  const started = await before.start({
    cwd: fixture.cwd,
    systemPrompt: "Be brief.",
    tools: [],
    guard,
    process: "shared",
  });
  if (!started.ok) throw new Error(started.error.reason);
  const sessionId = started.value;
  const first = {
    sessionId,
    requestId: RequestIdSchema.parse("r1"),
    parts: [{ type: "text", markdown: "go" }],
    whenBusy: "followUp",
  } as const;
  fixture.script([{ steps: [{ kind: "text", text: "one" }], usage: null }]);
  const firstLog = new EventLog({ harness: before, sessionId });
  await before.deliver(first);
  await firstLog.waitFor("turnEnded");

  const after = await fixture.restart();
  await after.attach({ sessionId, tools: [note], guard, process: "shared" });
  // A message the server before this one delivered is still known.
  expect(await after.deliver(first)).toEqual({ ok: true, value: { kind: "duplicate" } });
  fixture.script([
    {
      steps: [
        { kind: "toolCall", name: "note", toolKind: "other", paths: [], args: {}, output: "" },
      ],
      usage: null,
    },
  ]);
  const log = new EventLog({ harness: after, sessionId });
  await after.deliver({ ...first, requestId: RequestIdSchema.parse("r2") });
  expect((await log.waitFor("turnEnded")).outcome).toEqual({ kind: "completed" });
  expect(ran).toHaveLength(1);
  const transcript = await after.transcript({ sessionId });
  expect(transcript.ok && transcript.value.filter((entry) => entry.kind === "user")).toHaveLength(
    2,
  );
});
