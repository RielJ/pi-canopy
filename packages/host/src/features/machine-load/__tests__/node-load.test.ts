import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MachineSlots, slotCount } from "../machine-slots";
import { NodeLoad } from "../node-load";

let dir: string;
const nodes: NodeLoad[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "canopy-slots-"));
});
afterEach(async () => {
  await Promise.all(nodes.splice(0).map((node) => node.close()));
  rmSync(dir, { recursive: true, force: true });
});

/** A node of its own host: only the folder is shared. */
function node(count = 1, maxWaitMs = 10_000): NodeLoad {
  const slots = new MachineSlots({ dir, count, pollMs: 10 });
  const created = new NodeLoad({ slots, maxWaitMs, shellPollMs: 20 });
  nodes.push(created);
  return created;
}

function watch(started: Promise<number>): { done: boolean } {
  const state = { done: false };
  void started.then(() => (state.done = true));
  return state;
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it("counts slots by cores and memory", () => {
  const gb = 1024 ** 3;
  expect(slotCount(10, 32 * gb)).toBe(3);
  expect(slotCount(16, 16 * gb)).toBe(2);
  expect(slotCount(2, 4 * gb)).toBe(1);
});

it("a second node waits until the first one's command ends", async () => {
  const [a, b] = [node(), node()];
  await a.start("a1", undefined);
  const second = b.start("b1", undefined);
  const state = watch(second);
  await pause(80);
  expect(state.done).toBe(false);
  await a.end("a1");
  expect(await second).toBeGreaterThanOrEqual(70);
});

it("one node's parallel calls share a slot and keep it until the last one ends", async () => {
  const [a, b] = [node(), node()];
  await a.start("a1", undefined);
  await a.start("a2", undefined);
  const second = b.start("b1", undefined);
  const state = watch(second);
  await a.end("a1");
  await pause(80);
  expect(state.done).toBe(false);
  await a.end("a2");
  await second;
});

it("a command that outlives its tool call keeps the slot", async () => {
  const [a, b] = [node(), node()];
  await a.start("a1", undefined);
  const shell = spawn("bash", ["-c", await a.tracked("a1", "echo up; sleep 30; true")]);
  const exited = once(shell, "exit");
  await once(shell.stdout, "data");
  await a.end("a1");
  const second = b.start("b1", undefined);
  const state = watch(second);
  await pause(80);
  expect(state.done).toBe(false);
  shell.kill("SIGKILL");
  await exited;
  await second;
});

it("an open approval gives the slot back, and the call takes one again", async () => {
  const [a, b] = [node(), node()];
  await a.start("a1", undefined);
  await a.idle(undefined, async () => {
    await b.start("b1", undefined);
    setTimeout(() => void b.end("b1"), 30);
  });
  const state = watch(b.start("b2", undefined));
  await pause(80);
  expect(state.done).toBe(false);
  await a.end("a1");
  await vi.waitFor(() => expect(state.done).toBe(true));
});

it("stops waiting on abort and after the longest wait", async () => {
  await node().start("a1", undefined);
  const abort = new AbortController();
  const aborted = node().start("b1", abort.signal);
  abort.abort();
  expect(await aborted).toBeLessThan(1_000);
  expect(await node(1, 50).start("c1", undefined)).toBeLessThan(1_000);
});
