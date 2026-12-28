/** Retry on pi, which cannot run a turn again: the session gets a message to go on (F132). */
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { writesIn } from "../../port/contract-fixture";
import { EventLog } from "../../port/event-log";
import { RequestIdSchema } from "../../port/ids";
import type { ScriptedReply } from "./contract-extension";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000 });
afterAll(disposePiFixtures, 60_000);

it("goes on after a turn the model failed", async () => {
  const fixture = piContractFixture();
  const { harness, cwd, root } = fixture;
  const started = await harness.start({
    cwd,
    systemPrompt: "",
    tools: [],
    guard: writesIn(cwd),
    process: "shared",
  });
  if (!started.ok) throw new Error(started.error.reason);
  const sessionId = started.value;
  const { retry } = harness.capabilities;
  if (!retry.on) throw new Error("retry is off");
  const log = new EventLog({ harness, sessionId });
  const failure: ScriptedReply = { blocks: [], calls: [], error: "invalid api key" };
  appendFileSync(join(root, "script", "replies.jsonl"), `${JSON.stringify(failure)}\n`);
  await harness.deliver({
    sessionId,
    requestId: RequestIdSchema.parse("first"),
    parts: [{ type: "text", markdown: "Build it" }],
    whenBusy: "followUp",
  });
  const failed = await log.waitFor("turnEnded");
  expect(failed.outcome).toMatchObject({ kind: "failed", message: "invalid api key" });

  fixture.script([{ steps: [{ kind: "text", text: "built" }], usage: null }]);
  const again = { sessionId, requestId: RequestIdSchema.parse("again"), prompt: "Go on." };
  expect(await retry.retry(again)).toMatchObject({ ok: true });
  const ended = await log.waitFor("turnEnded", ({ turnId }) => turnId !== failed.turnId);
  expect(ended.outcome.kind).toBe("completed");
  expect(readFileSync(join(root, "script", "last-request"), "utf8")).toContain("Go on.");
});
