import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { RequestIdSchema, type SessionId, SessionIdSchema } from "../../port/ids";
import { PiHarness } from "../pi-harness";

const SCRIPTED_EXTENSION = fileURLToPath(
  import.meta.resolve("@pi-canopy/host/testing/scripted-extension"),
);
/** Each test starts real host processes. */
const HOST_TIMEOUT = 60_000;
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A scripted pi agent dir under a short root (host socket paths stay under 104 bytes). */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ph-"));
  const agentDir = join(root, "agent");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(
    join(agentDir, "extensions", "scripted.ts"),
    `export { default } from ${JSON.stringify(SCRIPTED_EXTENSION)};\n`,
  );
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "scripted", defaultModel: "s1" }),
  );
  const cwd = join(root, "repo");
  mkdirSync(cwd);
  const harnesses: PiHarness[] = [];
  cleanups.push(async () => {
    await harnesses.at(-1)?.shutdown();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    cwd,
    harness(): PiHarness {
      const harness = new PiHarness({
        dataDir: join(root, "data"),
        logsDir: join(root, "logs"),
        log: silent,
        agentDir,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          PI_CODING_AGENT_DIR: agentDir,
          PI_OFFLINE: "1",
        },
        resolveRelease: () => ({
          source: "bundled",
          version: "1.10.0",
          reason: "no-install",
          note: "",
        }),
      });
      harnesses.push(harness);
      return harness;
    },
  };
}

async function started(harness: PiHarness, cwd: string): Promise<SessionId> {
  const result = await harness.start({ cwd, systemPrompt: "Be brief.", tools: [] });
  if (!result.ok) throw new Error(result.error.reason);
  return result.value;
}

function say(harness: PiHarness, sessionId: SessionId, requestId: string, text: string) {
  return harness.deliver({
    sessionId,
    requestId: RequestIdSchema.parse(requestId),
    parts: [{ type: "text", markdown: text }],
    whenBusy: "followUp",
  });
}

async function activityOf(harness: PiHarness, sessionId: SessionId): Promise<string> {
  const result = await harness.activity({ sessionId });
  return result.ok ? result.value.kind : result.error.kind;
}

describe("PiHarness on a scripted pi host", () => {
  it(
    "reports health, starts a session and runs a delivery once per request id",
    async () => {
      const { cwd, harness } = fixture();
      const pi = harness();
      expect(await pi.health()).toEqual({ kind: "available" });
      const sessionId = await started(pi, cwd);

      const first = await say(pi, sessionId, "r1", "say hello");
      expect(first.ok && first.value.kind).toBe("started");
      await expect.poll(() => activityOf(pi, sessionId), { timeout: 10_000 }).toBe("idle");

      expect(await say(pi, sessionId, "r1", "say hello")).toEqual({
        ok: true,
        value: { kind: "duplicate" },
      });
    },
    HOST_TIMEOUT,
  );

  it(
    "aborts a running turn; abort on an idle session is a no-op",
    async () => {
      const { cwd, harness } = fixture();
      const pi = harness();
      const sessionId = await started(pi, cwd);
      expect(await pi.abort({ sessionId })).toEqual({ ok: true, value: undefined });

      const delivered = await say(pi, sessionId, "r1", "wait a minute");
      if (!delivered.ok || delivered.value.kind !== "started") throw new Error("not started");
      expect(await pi.activity({ sessionId })).toEqual({
        ok: true,
        value: { kind: "running", turnId: delivered.value.turnId },
      });

      expect(await pi.abort({ sessionId })).toEqual({ ok: true, value: undefined });
      expect(await activityOf(pi, sessionId)).toBe("idle");
    },
    HOST_TIMEOUT,
  );

  it(
    "steers or queues a message to a running session",
    async () => {
      const { cwd, harness } = fixture();
      const pi = harness();
      const sessionId = await started(pi, cwd);
      const delivered = await say(pi, sessionId, "r1", "wait a moment");
      if (!delivered.ok || delivered.value.kind !== "started") throw new Error("not started");

      const steered = await pi.deliver({
        sessionId,
        requestId: RequestIdSchema.parse("r2"),
        parts: [{ type: "text", markdown: "also this" }],
        whenBusy: "steer",
      });
      expect(steered).toEqual({
        ok: true,
        value: { kind: "steered", turnId: delivered.value.turnId },
      });
      expect(await say(pi, sessionId, "r3", "then this")).toEqual({
        ok: true,
        value: { kind: "queued" },
      });
      await expect.poll(() => activityOf(pi, sessionId), { timeout: 10_000 }).toBe("idle");
    },
    HOST_TIMEOUT,
  );

  it(
    "attaches after a restart and still dedupes delivery",
    async () => {
      const { cwd, harness } = fixture();
      const before = harness();
      const sessionId = await started(before, cwd);
      await say(before, sessionId, "r1", "say hello");
      await expect.poll(() => activityOf(before, sessionId), { timeout: 10_000 }).toBe("idle");
      before.detach();

      const after = harness();
      expect(await activityOf(after, sessionId)).toBe("unknown_session");
      expect(await after.attach({ sessionId, tools: [] })).toEqual({ ok: true, value: undefined });
      expect(await say(after, sessionId, "r1", "say hello")).toEqual({
        ok: true,
        value: { kind: "duplicate" },
      });
      const second = await say(after, sessionId, "r2", "say hello");
      expect(second.ok && second.value.kind).toBe("started");
    },
    HOST_TIMEOUT,
  );

  it("refuses an id it does not know", async () => {
    const { harness } = fixture();
    const pi = harness();
    const unknown = SessionIdSchema.parse("pi:nonsense");
    expect(await say(pi, unknown, "r1", "hi")).toEqual({
      ok: false,
      error: { kind: "unknown_session" },
    });
    expect(await pi.attach({ sessionId: unknown, tools: [] })).toEqual({
      ok: false,
      error: { kind: "unknown_session" },
    });
  });
});
