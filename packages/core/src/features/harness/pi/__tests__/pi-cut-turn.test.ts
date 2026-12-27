/** How a turn ends that nobody stopped: its step limit ended it, or its pi host went away. */
import { afterAll, expect, it, vi } from "vitest";
import type { ScriptedStep } from "../../port/contract-fixture";
import { EventLog } from "../../port/event-log";
import type { SessionGuard } from "../../port/harness";
import { RequestIdSchema } from "../../port/ids";
import { PiHarness } from "../pi-harness";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000 });
afterAll(disposePiFixtures, 60_000);

const CALL: ScriptedStep = {
  kind: "toolCall",
  name: "note",
  toolKind: "other",
  paths: [],
  args: {},
  output: "ok",
};
const HOLD: ScriptedStep = { kind: "hold" };
const text = (value: string): ScriptedStep => ({ kind: "text", text: value });

async function running(steps: readonly ScriptedStep[], more: Partial<SessionGuard> = {}) {
  const fixture = piContractFixture();
  const { harness, cwd } = fixture;
  const started = await harness.start({
    cwd,
    systemPrompt: "Be brief.",
    tools: [],
    guard: { folder: cwd, writes: true, ...more },
    process: "shared",
  });
  if (!started.ok) throw new Error(started.error.reason);
  const sessionId = started.value;
  fixture.script([{ steps, usage: null }]);
  const log = new EventLog({ harness, sessionId });
  await harness.deliver({
    sessionId,
    requestId: RequestIdSchema.parse("r1"),
    parts: [{ type: "text", markdown: "go" }],
    whenBusy: "followUp",
  });
  return { fixture, harness, cwd, sessionId, log };
}

it("tells a turn its step limit ended from one that was stopped", async () => {
  const limited = await running([CALL, text("b"), CALL, text("c")], { maxSteps: 2 });
  expect(await limited.log.waitFor("turnEnded")).toMatchObject({
    outcome: { kind: "failed", cut: "limit" },
  });

  const stopped = await running([text("a"), HOLD]);
  await stopped.log.waitFor("textDelta");
  await stopped.harness.abort({ sessionId: stopped.sessionId });
  expect(await stopped.log.waitFor("turnEnded")).toMatchObject({ outcome: { kind: "aborted" } });
});

it.each(["SIGTERM", "SIGKILL"] as const)(
  "tells a turn its host's %s cut off, and the session runs on at once",
  async (signal) => {
    const { fixture, harness, sessionId, log } = await running([text("a"), HOLD]);
    await log.waitFor("textDelta");
    if (!(harness instanceof PiHarness)) throw new Error("not pi");
    const [host] = (await harness.hosts()).list();
    if (host === undefined) throw new Error("no host");
    process.kill(host.record.pid, signal);
    expect(await log.waitFor("turnEnded")).toMatchObject({
      outcome: { kind: "failed", cut: "process" },
    });

    fixture.script([{ steps: [text("b")], usage: null }]);
    const next = new EventLog({ harness, sessionId });
    await harness.deliver({
      sessionId,
      requestId: RequestIdSchema.parse("r2"),
      parts: [{ type: "text", markdown: "go on" }],
      whenBusy: "followUp",
    });
    expect(await next.waitFor("turnEnded")).toMatchObject({ outcome: { kind: "completed" } });
  },
);

it("runs past 30 steps without a limit", async () => {
  const steps = Array.from({ length: 35 }, (_, at) => [text(`step ${at}`), CALL]).flat();
  const { log } = await running(steps);
  expect(await log.waitFor("turnEnded")).toMatchObject({ outcome: { kind: "completed" } });
});

it("lifts the limit of a turn that already runs when a new server attaches", async () => {
  // As in a host an older server opened: its policy ends every run.
  const steps = [text("a"), HOLD, CALL, text("b"), CALL, text("c"), CALL, text("d")];
  const { fixture, cwd, sessionId, log } = await running(steps, { maxSteps: 2 });
  await log.waitFor("textDelta");
  const after = await fixture.restart();
  const guard = { folder: cwd, writes: true };
  await after.attach({ sessionId, tools: [], guard, process: "shared" });
  const next = new EventLog({ harness: after, sessionId });
  fixture.release({ sessionId });
  expect(await next.waitFor("turnEnded")).toMatchObject({ outcome: { kind: "completed" } });
});
