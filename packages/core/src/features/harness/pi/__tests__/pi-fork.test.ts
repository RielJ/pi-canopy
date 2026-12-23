/** What the contract suite cannot see of a pi fork: its real folder, its prompt, and a restart. */
import { chmodSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { EventLog } from "../../port/event-log";
import type { Harness } from "../../port/harness";
import { writesIn } from "../../port/contract-fixture";
import { RequestIdSchema, type SessionId } from "../../port/ids";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000 });
afterAll(disposePiFixtures, 60_000);

async function say(harness: Harness, sessionId: SessionId, requestId: string): Promise<void> {
  const log = new EventLog({ harness, sessionId });
  const delivered = await harness.deliver({
    sessionId,
    requestId: RequestIdSchema.parse(requestId),
    parts: [{ type: "text", markdown: requestId }],
    whenBusy: "followUp",
  });
  if (!delivered.ok || delivered.value.kind !== "started") throw new Error("not started");
  await log.waitFor("turnEnded");
  log.unsubscribe();
}

it("a fork runs in its folder with its prompt, and is known again after a restart", async () => {
  const fixture = piContractFixture({ realTools: true });
  const { harness, cwd, root } = fixture;
  const started = await harness.start({
    cwd,
    systemPrompt: "PROMPT-SOURCE",
    tools: [],
    guard: writesIn(cwd),
    process: "shared",
  });
  if (!started.ok) throw new Error(started.error.reason);
  const pwd = {
    steps: [
      {
        kind: "toolCall",
        name: "bash",
        toolKind: "shell",
        paths: [],
        args: { command: "pwd" },
        output: "",
      },
      { kind: "text", text: "done" },
    ],
    usage: null,
  } as const;
  fixture.script([{ steps: [{ kind: "text", text: "one" }], usage: null }, pwd, pwd]);
  await say(harness, started.value, "first");

  const { fork } = harness.capabilities;
  if (!fork.on) throw new Error("fork is off");
  const other = join(root, "other");
  mkdirSync(other);
  const forked = await fork.fork({
    sessionId: started.value,
    cwd: other,
    systemPrompt: "PROMPT-FORK",
    guard: writesIn(other),
    process: "shared",
  });
  if (!forked.ok) throw new Error(forked.error.kind);
  await say(harness, forked.value, "in the fork");
  expect(await shellOutputs(harness, forked.value)).toEqual([realpathSync(other)]);

  const before = await harness.transcript({ sessionId: forked.value });
  const restarted = await fixture.restart();
  expect(await restarted.transcript({ sessionId: forked.value })).toEqual(before);
  expect(
    await restarted.attach({
      sessionId: forked.value,
      tools: [],
      guard: writesIn(other),
      process: "shared",
    }),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  await say(restarted, forked.value, "after the restart");
  expect(await shellOutputs(restarted, forked.value)).toEqual([
    realpathSync(other),
    realpathSync(other),
  ]);

  const prompts = readFileSync(join(root, "script", "prompts"), "utf8")
    .trim()
    .split("\n");
  expect(prompts.map((prompt) => /PROMPT-\w+/.exec(prompt)?.[0])).toEqual([
    "PROMPT-SOURCE",
    ...Array.from({ length: 4 }, () => "PROMPT-FORK"),
  ]);
});

it("a fork the host cannot open is a failure to show, not a throw", async () => {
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
  await say(harness, started.value, "first");
  const { fork } = harness.capabilities;
  if (!fork.on) throw new Error("fork is off");
  // The fork's own folder cannot be made here.
  const sessions = join(root, "data", "sessions");
  chmodSync(sessions, 0o500);
  const forked = await fork.fork({
    sessionId: started.value,
    guard: writesIn(cwd),
    process: "shared",
  });
  chmodSync(sessions, 0o700);
  expect(forked).toMatchObject({ ok: false, error: { kind: "unavailable" } });
  expect(
    (await fork.fork({ sessionId: started.value, guard: writesIn(cwd), process: "shared" })).ok,
  ).toBe(true);
});

async function shellOutputs(harness: Harness, sessionId: SessionId): Promise<string[]> {
  const transcript = await harness.transcript({ sessionId });
  if (!transcript.ok) throw new Error(transcript.error.kind);
  return transcript.value.flatMap((entry) =>
    entry.kind === "assistant"
      ? entry.parts.flatMap((part) =>
          part.type === "toolCall" && part.result !== undefined
            ? [realpathSync(part.result.text.trim())]
            : [],
        )
      : [],
  );
}
