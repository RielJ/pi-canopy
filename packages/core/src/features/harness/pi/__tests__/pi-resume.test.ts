import { afterAll, expect, it, vi } from "vitest";
import type { ContractFixture } from "../../port/contract-fixture";
import { writesIn } from "../../port/contract-fixture";
import { RequestIdSchema } from "../../port/ids";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

afterAll(disposePiFixtures);
vi.setConfig({ testTimeout: 60_000 });

async function resume(fixture: ContractFixture, savedId: string) {
  const { terminal } = fixture.harness.capabilities;
  if (!terminal.on) throw new Error("terminal is off");
  const resumed = await terminal.resume({
    savedId,
    cwd: fixture.cwd,
    systemPrompt: "Test.",
    tools: [],
    guard: writesIn(fixture.cwd),
    process: "own",
  });
  if (!resumed.ok) throw new Error(resumed.error.kind);
  return resumed.value.sessionId;
}

const say = (requestId: string, text: string) => ({
  requestId: RequestIdSchema.parse(requestId),
  parts: [{ type: "text" as const, markdown: text }],
  whenBusy: "followUp" as const,
});

it("does not write a session another canopy has open, and says who has it", async () => {
  const mine = piContractFixture();
  const savedId = mine.saveOutside("from a terminal");
  const theirs = piContractFixture({ sharing: mine });
  mine.script([{ steps: [{ kind: "text", text: "theirs" }], usage: null }]);
  const held = await resume(theirs, savedId);
  await theirs.harness.deliver({ sessionId: held, ...say("r1", "hello") });

  const sessionId = await resume(mine, savedId);
  await expect(mine.harness.deliver({ sessionId, ...say("r2", "me too") })).rejects.toThrow(
    "Another pi-canopy has this session open.",
  );
  // It can still be read.
  expect((await mine.harness.transcript({ sessionId })).ok).toBe(true);
});

it("goes on with a resumed session after a restart", async () => {
  const fixture = piContractFixture();
  const sessionId = await resume(fixture, fixture.saveOutside("from a terminal"));
  const restarted = await fixture.restart();
  const guard = writesIn(fixture.cwd);
  const attached = await restarted.attach({ sessionId, tools: [], guard, process: "own" });
  expect(attached.ok).toBe(true);
  fixture.script([{ steps: [{ kind: "text", text: "back" }], usage: null }]);
  const delivered = await restarted.deliver({ sessionId, ...say("r1", "more") });
  expect(delivered).toMatchObject({ ok: true, value: { kind: "started" } });
});
