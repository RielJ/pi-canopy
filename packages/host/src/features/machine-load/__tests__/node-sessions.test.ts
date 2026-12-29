/** Two hosts with one agent folder stand for two trees on one machine. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionEvent } from "@/features/protocol/messages";
import { SCRIPTED_MODEL_REF } from "@/features/testing/scripted-provider";
import { createTestHost, type TestHost } from "@/features/testing/test-host";
import { type HeldSlots, MachineSlots, slotCount } from "../machine-slots";

let agentDir: string;
let taken: HeldSlots[] = [];
let h: TestHost;
const slots = () => new MachineSlots({ dir: join(agentDir, "state", "canopy-slots"), pollMs: 10 });

beforeEach(async () => {
  agentDir = mkdtempSync(join(tmpdir(), "canopy-load-"));
  h = await createTestHost({ agentDir });
  await h.registry.open({
    sessionKey: "node",
    cwd: h.tempDir("cwd"),
    sessionDir: h.tempDir("sessions"),
    role: "node",
    readOnly: false,
    checkTerminalPi: false,
    canopyTools: [],
    model: SCRIPTED_MODEL_REF,
  });
  for (let slot = 0; slot < slotCount(); slot += 1) {
    const held = await slots().take({ maxWaitMs: 0 });
    if (held !== undefined) taken.push(held);
  }
});
afterEach(async () => {
  await h.dispose();
  await Promise.all(taken.map((held) => held.release()));
  taken = [];
  rmSync(agentDir, { recursive: true, force: true });
});

const typeOf = (event: SessionEvent) =>
  typeof event.event === "object" && event.event !== null && "type" in event.event
    ? event.event.type
    : undefined;
const ended = () => h.events.filter((event) => typeOf(event) === "tool_execution_end");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function run(command: string): Promise<void> {
  h.provider.push(
    { kind: "tools", calls: [{ name: "bash", arguments: { command }, id: "b1" }] },
    { kind: "text", text: "ok" },
  );
  await h.registry.prompt({ sessionKey: "node", text: "go" });
}

it("a heavy command waits while the machine is full, and gives its slot back", async () => {
  expect(taken).toHaveLength(slotCount());
  await run("true || tsc; echo it ran");
  await pause(300);
  expect(ended()).toEqual([]);
  await taken.pop()?.release();
  await h.waitForEvent((event) => typeOf(event) === "agent_settled");
  expect(JSON.stringify(ended())).toContain("it ran");
  const again = await slots().take({ maxWaitMs: 2_000 });
  expect(again).toBeDefined();
  await again?.release();
});

it("a heavy command that also waits for another session is refused at once", async () => {
  await run("echo it ran; true || tsc; canopy wait abc");
  await h.waitForEvent((event) => typeOf(event) === "agent_settled");
  expect(JSON.stringify(ended())).toContain("call of its own");
  expect(JSON.stringify(ended())).not.toContain("it ran");
});

it("a light command does not wait", async () => {
  await run("echo it ran");
  await h.waitForEvent((event) => typeOf(event) === "agent_settled");
  expect(JSON.stringify(ended())).toContain("it ran");
});

it("a node is told not to ask for a quiet machine", async () => {
  await run("echo it ran");
  await h.waitForEvent((event) => typeOf(event) === "agent_settled");
  expect(JSON.stringify(h.provider.requests)).toContain(
    "Never ask the user or another node for a quiet",
  );
});

it("a stopped run stops waiting and never runs the command", async () => {
  await run("true || tsc; echo it ran");
  await pause(100);
  await h.registry.abort({ sessionKey: "node" });
  await h.waitForEvent((event) => typeOf(event) === "agent_settled");
  expect(JSON.stringify(ended())).not.toContain("it ran");
});
