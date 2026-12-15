/**
 * The fold on its own, then the S11 golden check: each scenario runs on a real host process with
 * the scripted model, and the view folded from its events, and the one folded from its session
 * file, both equal what Pi Durable showed for the same scenario (`fixtures/durable-views.json`).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionEvent } from "@pi-canopy/host/protocol/messages";
import { readSessionFile } from "@pi-canopy/host/protocol/read-session";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HostManager } from "@/features/engine/hosts/host-manager";
import {
  GOLDEN_SCENARIO_NAMES,
  GOLDEN_SCENARIOS,
  type GoldenScenario,
  type NormalView,
  normalizeView,
} from "./fixtures/normalize-view";
import { LiveDoc } from "./live-doc";

const entry = (
  id: string,
  parentId: string | null,
  rest: { type: string; [key: string]: unknown },
) => ({
  id,
  parentId,
  timestamp: "2026-12-15T00:00:00.000Z",
  ...rest,
});
const userEntry = (id: string, parentId: string | null, text: string) =>
  entry(id, parentId, {
    type: "message",
    message: { role: "user", content: [{ type: "text", text }], timestamp: 0 },
  });

describe("LiveDoc", () => {
  it("counts an entry once when it arrives from both the file and an event", () => {
    const doc = new LiveDoc(7);
    const first = userEntry("a", null, "hi");
    doc.addFile({ entries: [{ ordinal: 1, entry: first }] });
    doc.applyEvent({ type: "canopy_entries", first: 1, entries: [first] });

    const view = doc.view();

    expect(view.conversation.id).toBe(7);
    expect(view.entries.map((e) => [e.id, e.kind, e.conversationId])).toEqual([[1, "pi.user", 7]]);
  });

  it("shows only the active branch: the newest entry and its ancestors", () => {
    const doc = new LiveDoc(1);
    doc.applyEvent({
      type: "canopy_entries",
      first: 1,
      entries: [
        entry("m", null, { type: "model_change", provider: "p", modelId: "m" }),
        userEntry("a", "m", "first"),
        userEntry("b", "a", "abandoned"),
        userEntry("c", "a", "taken"),
      ],
    });

    expect(normalizeView(doc.view()).entries).toEqual([
      { kind: "pi.user", messages: [{ role: "user", text: "first" }] },
      { kind: "pi.user", messages: [{ role: "user", text: "taken" }] },
    ]);
  });

  it("keeps a running tool's output in its slot and clears the slots when the turn ends", () => {
    const doc = new LiveDoc(1);
    doc.applyEvent({ type: "agent_start" });
    doc.applyEvent({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: {} });
    doc.applyEvent({
      type: "tool_execution_update",
      toolCallId: "t1",
      partialResult: { content: [{ type: "text", text: "line 1\n" }] },
    });

    expect(doc.view().docs["pi.live"].tools).toEqual([
      { callId: "t1", name: "bash", status: "running", output: "line 1\n" },
    ]);

    doc.applyEvent({ type: "tool_execution_end", toolCallId: "t1", result: {}, isError: false });
    expect(doc.view().docs["pi.live"].tools?.[0]?.status).toBe("done");
    doc.applyEvent({ type: "turn_end" });
    expect(doc.view().docs["pi.live"].tools).toBeUndefined();
  });

  it("keeps a failed run's reason after it settles, and clears it when the next run starts", () => {
    const doc = new LiveDoc(1);
    doc.applyEvent({ type: "agent_start" });
    doc.applyEvent({
      type: "message_end",
      message: { role: "assistant", content: [], stopReason: "aborted", timestamp: 0 },
    });
    doc.applyEvent({ type: "agent_end", messages: [], willRetry: false });
    doc.applyEvent({ type: "agent_settled", aborted: true });

    expect(doc.view().docs["pi.live"]).toEqual({ runFailure: { reason: "aborted" } });
    doc.applyEvent({ type: "agent_start" });
    expect(doc.view().docs["pi.live"]).toEqual({ run: { turns: 0 } });
  });

  it("ignores events it does not fold", () => {
    const doc = new LiveDoc(1);
    doc.applyEvent({ type: "queue_update", steering: [], followUp: [] });
    doc.applyEvent("not an event");
    expect(doc.view().docs["pi.live"]).toEqual({});
  });
});

// ---- golden: a real host against the Durable captures ----

const HOST_FILE = (path: string) =>
  fileURLToPath(new URL(path, import.meta.resolve("@pi-canopy/host/protocol/host-launch")));
const SCRIPTED_EXTENSION = HOST_FILE("../testing/scripted-extension.ts");
const GOLDEN: Record<GoldenScenario, NormalView> = JSON.parse(
  readFileSync(new URL("./fixtures/durable-views.json", import.meta.url), "utf8"),
);
const silent = { info: () => {}, warn: () => {}, error: () => {} };

let root: string;
let manager: HostManager;
const events: SessionEvent[] = [];

beforeAll(() => {
  // Short root: socket paths must stay under 104 bytes.
  root = mkdtempSync(join(tmpdir(), "ld-"));
  const agentDir = join(root, "agent");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(
    join(agentDir, "extensions", "scripted.ts"),
    `export { default } from ${JSON.stringify(SCRIPTED_EXTENSION)};\n`,
  );
  // Small enough that the compaction scenario's 400-character prompts leave something to cut.
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ compaction: { keepRecentTokens: 150 } }),
  );
  manager = new HostManager({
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
    bind: (connection) => {
      connection.onNotification("session.event", (event) => events.push(event));
      connection.onNotification("session.status", () => {});
    },
    onHostLost: () => {},
  });
});

afterAll(async () => {
  await manager.shutdownAll({ graceful: false });
  rmSync(root, { recursive: true, force: true });
});

function eventsOf(sessionKey: string): unknown[] {
  return events.filter((event) => event.sessionKey === sessionKey).map((event) => event.event);
}

function settledCount(sessionKey: string): number {
  return eventsOf(sessionKey).filter(
    (event) =>
      typeof event === "object" &&
      event !== null &&
      "type" in event &&
      event.type === "agent_settled",
  ).length;
}

async function waitFor(what: string, probe: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`no ${what} within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Runs `scenario` on a fresh session and returns its views from events and from the file. */
async function run(scenario: GoldenScenario): Promise<{ live: NormalView; file: NormalView }> {
  const sessionKey = `golden:${scenario}`;
  const host = await manager.acquire("tree", sessionKey);
  const cwd = join(root, "work", scenario);
  mkdirSync(cwd, { recursive: true });
  const opened = await host.connection.request("session.open", {
    sessionKey,
    requestId: `${sessionKey}:open`,
    role: "node",
    cwd,
    sessionDir: join(root, "sessions"),
    model: { provider: "scripted", modelId: "s1" },
  });
  for (const [i, text] of GOLDEN_SCENARIOS[scenario].entries()) {
    await host.connection.request("session.prompt", {
      sessionKey,
      requestId: `${sessionKey}:${i}`,
      text,
    });
    await waitFor(`${sessionKey} turn ${i}`, () => settledCount(sessionKey) > i);
  }
  if (scenario === "compaction") {
    await host.connection.request("session.compact", {
      sessionKey,
      requestId: `${sessionKey}:compact`,
    });
  }
  await host.connection.request("session.close", { sessionKey, requestId: `${sessionKey}:close` });
  manager.releaseSession(sessionKey);

  const live = new LiveDoc(1);
  for (const event of eventsOf(sessionKey)) live.applyEvent(event);
  const file = new LiveDoc(1);
  file.addFile(await readSessionFile(opened.file));
  return { live: normalizeView(live.view()), file: normalizeView(file.view()) };
}

describe("LiveDoc against the Durable golden views", () => {
  it.each(GOLDEN_SCENARIO_NAMES)("%s", async (scenario) => {
    const { live, file } = await run(scenario);

    expect(live).toEqual(GOLDEN[scenario]);
    // The file has the transcript only; the run state lives in events.
    expect(file.entries).toEqual(GOLDEN[scenario].entries);
  });
});
