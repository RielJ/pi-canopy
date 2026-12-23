/** What the contract suite cannot see of a pi discard: the files, the host's place, a dead host. */
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { EventLog } from "../../port/event-log";
import { writesIn } from "../../port/contract-fixture";
import { RequestIdSchema, type SessionId } from "../../port/ids";
import { PiHarness } from "../pi-harness";
import { decodeSessionId, encodeSessionId, type PiSessionRef } from "../session-id";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000 });
afterAll(disposePiFixtures, 60_000);

function setup() {
  const fixture = piContractFixture();
  const { harness, cwd } = fixture;
  if (!(harness instanceof PiHarness)) throw new Error("not the pi harness");
  /** A session with a turn, so pi wrote its file. */
  const prompted = async (): Promise<{ sessionId: SessionId; ref: PiSessionRef }> => {
    const started = await harness.start({
      cwd,
      systemPrompt: "Be brief.",
      tools: [],
      guard: writesIn(cwd),
      process: "shared",
    });
    if (!started.ok) throw new Error(started.error.reason);
    const sessionId = started.value;
    const log = new EventLog({ harness, sessionId });
    fixture.script([{ steps: [{ kind: "text", text: "one" }], usage: null }]);
    await harness.deliver({
      sessionId,
      requestId: RequestIdSchema.parse("r1"),
      parts: [{ type: "text", markdown: "hello" }],
      whenBusy: "followUp",
    });
    await log.waitFor("turnEnded");
    const ref = decodeSessionId(sessionId);
    if (ref === undefined) throw new Error("not a pi session id");
    expect(existsSync(ref.file)).toBe(true);
    return { sessionId, ref };
  };
  const hostOf = async ({ key }: PiSessionRef) =>
    (await harness.terminalAccess().hosts()).hostFor(key);
  const promptsOf = ({ key }: PiSessionRef) =>
    readdirSync(join(fixture.root, "data", "prompts")).filter((name) => name.startsWith(key));
  return { fixture, harness, prompted, hostOf, promptsOf };
}

it("removes the session's own files and frees its place on the host", async () => {
  const { harness, prompted, hostOf, promptsOf } = setup();
  const gone = await prompted();
  const kept = await prompted();
  const host = await hostOf(gone.ref);
  expect(host?.sessionCount).toBe(2);

  expect(await harness.discard({ sessionId: gone.sessionId })).toEqual({
    ok: true,
    value: undefined,
  });

  expect(existsSync(gone.ref.file)).toBe(false);
  expect(promptsOf(gone.ref)).toEqual([]);
  expect(await hostOf(gone.ref)).toBeUndefined();
  expect(host?.sessionCount).toBe(1);
  // The host itself, not only core's count of it.
  const heldByHost = (sessionKey: string) =>
    host?.connection.request("session.replay", { sessionKey, sinceSeq: 0 });
  await expect(heldByHost(gone.ref.key)).rejects.toThrow("unknownSession");
  await expect(heldByHost(kept.ref.key)).resolves.toMatchObject({ status: "idle" });
  expect(existsSync(kept.ref.file)).toBe(true);
  expect(promptsOf(kept.ref)).toEqual([`${kept.ref.key}.md`]);
});

it("removes the files when the session's host is dead", async () => {
  const { harness, prompted, hostOf, promptsOf } = setup();
  const { sessionId, ref } = await prompted();
  const pid = (await hostOf(ref))?.record.pid;
  if (pid === undefined) throw new Error("no host");
  process.kill(pid, "SIGKILL");

  expect(await harness.discard({ sessionId })).toEqual({ ok: true, value: undefined });

  expect(existsSync(ref.file)).toBe(false);
  expect(promptsOf(ref)).toEqual([]);
  expect(
    await harness.attach({ sessionId, tools: [], guard: writesIn("/repo"), process: "shared" }),
  ).toEqual({
    ok: false,
    error: { kind: "unknown_session" },
  });
});

it("removes a fork's file and leaves its source and the folders", async () => {
  const { harness, prompted } = setup();
  const source = await prompted();
  const { fork } = harness.capabilities;
  if (!fork.on) throw new Error("fork is off");
  const forked = await fork.fork({
    sessionId: source.sessionId,
    guard: writesIn("/repo"),
    process: "shared",
  });
  if (!forked.ok) throw new Error(forked.error.kind);
  const file = decodeSessionId(forked.value)?.file ?? "";
  expect(existsSync(file)).toBe(true);

  expect(await harness.discard({ sessionId: forked.value })).toEqual({
    ok: true,
    value: undefined,
  });

  expect(existsSync(file)).toBe(false);
  expect(existsSync(dirname(file))).toBe(true);
  expect(existsSync(source.ref.file)).toBe(true);
});

it("leaves a session file that is not in canopy's own session folder", async () => {
  const { fixture, harness, prompted } = setup();
  const { ref } = await prompted();
  const outside = join(fixture.root, "mine.jsonl");
  writeFileSync(outside, "");

  const sessionId = encodeSessionId({ ...ref, file: outside });
  expect((await harness.discard({ sessionId })).ok).toBe(true);

  expect(existsSync(outside)).toBe(true);
});
