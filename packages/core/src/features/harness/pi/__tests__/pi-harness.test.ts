import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { writesIn } from "../../port/contract-fixture";
import { RequestIdSchema, type SessionId, SessionIdSchema } from "../../port/ids";
import { BACKGROUND_TASK } from "@pi-canopy/host/testing/scripted-background-run";
import { PiHarness, type PiHarnessOptions } from "../pi-harness";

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
    agentDir,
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
  const result = await harness.start({
    cwd,
    systemPrompt: "Be brief.",
    tools: [],
    guard: writesIn(cwd),
    process: "shared",
  });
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
      expect(
        await after.attach({ sessionId, tools: [], guard: writesIn(cwd), process: "shared" }),
      ).toEqual({
        ok: true,
        value: undefined,
      });
      expect(await say(after, sessionId, "r1", "say hello")).toEqual({
        ok: true,
        value: { kind: "duplicate" },
      });
      const second = await say(after, sessionId, "r2", "say hello");
      expect(second.ok && second.value.kind).toBe("started");
    },
    HOST_TIMEOUT,
  );

  it(
    "keeps the session's model when it is cleared and pi has no default (F141)",
    async () => {
      const { cwd, agentDir, harness: make } = fixture();
      // pi falls back to any model it can use, so only a pi without one has no default.
      rmSync(join(agentDir, "extensions", "scripted.ts"));
      const harness = make();
      const sessionId = await started(harness, cwd);
      const { setModel } = harness.capabilities;
      if (!setModel.on) throw new Error("pi sets the model");
      expect(await setModel.setModel({ sessionId, model: null })).toEqual({
        ok: true,
        value: undefined,
      });
      await expect(
        setModel.setModel({ sessionId, model: { provider: "nope", id: "nope" } }),
      ).rejects.toThrow("unknownModel");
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
    expect(
      await pi.attach({
        sessionId: unknown,
        tools: [],
        guard: writesIn("/repo"),
        process: "shared",
      }),
    ).toEqual({
      ok: false,
      error: { kind: "unknown_session" },
    });
  });
});

describe("PiHarness reads", () => {
  it(
    "converts the session file to a transcript that survives a restart",
    async () => {
      const { cwd, harness } = fixture();
      const before = harness();
      const sessionId = await started(before, cwd);
      expect(await before.transcript({ sessionId })).toEqual({ ok: true, value: [] });

      await say(before, sessionId, "r1", "use the probe");
      await expect.poll(() => activityOf(before, sessionId), { timeout: 10_000 }).toBe("idle");
      const first = await before.transcript({ sessionId });
      if (!first.ok) throw new Error("unknown session");
      expect(first.value.map((entry) => entry.kind)).toEqual([
        "user",
        "assistant",
        "assistant",
        "usage",
      ]);
      const [user, call, answer, usage] = first.value;
      expect(user).toMatchObject({
        kind: "user",
        parts: [{ type: "text", markdown: "use the probe" }],
      });
      expect(user?.kind === "user" && user.at).toBeGreaterThan(0);
      expect(call?.kind === "assistant" && call.parts[0]).toMatchObject({
        type: "toolCall",
        name: "probe",
        status: "done",
        result: { text: "PROBE OUTPUT" },
      });
      expect(answer).toMatchObject({
        kind: "assistant",
        parts: [{ type: "text", markdown: "The probe said PROBE OUTPUT." }],
      });
      expect(usage?.kind).toBe("usage");

      before.detach();
      const after = harness();
      expect(await after.transcript({ sessionId })).toEqual(first);
      await after.attach({ sessionId, tools: [], guard: writesIn(cwd), process: "shared" });
      expect(await after.transcript({ sessionId })).toEqual(first);
    },
    HOST_TIMEOUT,
  );

  it("refuses the transcript of an id it does not know", async () => {
    const { harness } = fixture();
    const unknown = SessionIdSchema.parse("pi:nonsense");
    expect(await harness().transcript({ sessionId: unknown })).toEqual({
      ok: false,
      error: { kind: "unknown_session" },
    });
  });

  it(
    "reports a session as background while its run folder has a member going",
    async () => {
      const { cwd, harness } = fixture();
      const pi = harness();
      const sessionId = await started(pi, cwd);
      await say(pi, sessionId, "r1", "plan in the background");

      await expect.poll(() => activityOf(pi, sessionId), { timeout: 20_000 }).toBe("background");
      const activity = await pi.activity({ sessionId });
      expect(activity).toMatchObject({
        ok: true,
        value: { kind: "background", runs: [{ kind: "plan", label: BACKGROUND_TASK }] },
      });
      await expect.poll(() => activityOf(pi, sessionId), { timeout: 30_000 }).toBe("idle");
    },
    HOST_TIMEOUT,
  );

  it("has no one-shot without a small model", async () => {
    const { harness } = fixture();
    const pi = harness();
    expect(
      await pi.oneShot({ system: "s", input: "i", signal: new AbortController().signal }),
    ).toEqual({ ok: false, error: { reason: "no_small_model" } });
  });
});

describe("PiHarness health", () => {
  function bare(agentDir: string, release: PiHarnessOptions["resolveRelease"]) {
    return new PiHarness({
      dataDir: join(agentDir, "data"),
      logsDir: join(agentDir, "logs"),
      log: silent,
      agentDir,
      env: { PATH: process.env.PATH },
      ...(release === undefined ? {} : { resolveRelease: release }),
    });
  }
  const bundled = () =>
    ({ source: "bundled", version: "1.10.0", reason: "no-install", note: "" }) as const;

  it("is unavailable and logged out before pi has any credentials", async () => {
    const root = mkdtempSync(join(tmpdir(), "ph-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const health = await bare(root, bundled).health();
    expect(health).toMatchObject({
      kind: "unavailable",
      reason: expect.stringContaining("logged out"),
    });
  });

  it("is unavailable and not installed when the selected release lost its files", async () => {
    const root = mkdtempSync(join(tmpdir(), "ph-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const health = await bare(root, () => ({
      source: "installed",
      version: "1.9.0",
      releaseDir: join(root, "gone"),
      entry: join(root, "gone", "index.js"),
    })).health();
    expect(health).toMatchObject({
      kind: "unavailable",
      fixHint: expect.stringContaining("Install pi"),
    });
  });
});
