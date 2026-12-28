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

function watch(started: Promise<unknown>): { done: boolean } {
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
  await a.start("a1", "part", undefined);
  const second = b.start("b1", "part", undefined);
  const state = watch(second);
  await pause(80);
  expect(state.done).toBe(false);
  await a.end("a1");
  expect((await second).ms).toBeGreaterThanOrEqual(70);
});

it("tells when a wait starts and ends, but not a call that runs at once", async () => {
  const told: boolean[] = [];
  const slots = new MachineSlots({ dir, count: 1, pollMs: 10 });
  const b = new NodeLoad({ slots, onQueue: (isWaiting) => told.push(isWaiting) });
  nodes.push(b);
  await b.start("b1", "part", undefined);
  await b.end("b1");
  const a = node();
  await a.start("a1", "part", undefined);
  const second = b.start("b2", "part", undefined);
  await vi.waitFor(() => expect(told).toEqual([true]), { timeout: 3_000 });
  await a.end("a1");
  await second;
  expect(told).toEqual([true, false]);
});

it("one node's parallel calls share a slot and keep it until the last one ends", async () => {
  const [a, b] = [node(), node()];
  await a.start("a1", "part", undefined);
  await a.start("a2", "part", undefined);
  const second = b.start("b1", "part", undefined);
  const state = watch(second);
  await a.end("a1");
  await pause(80);
  expect(state.done).toBe(false);
  await a.end("a2");
  await second;
});

it("a command that outlives its tool call keeps the slot", async () => {
  const [a, b] = [node(), node()];
  await a.start("a1", "part", undefined);
  const shell = spawn("bash", ["-c", await a.tracked("a1", "echo up; sleep 30; true")]);
  const exited = once(shell, "exit");
  await once(shell.stdout, "data");
  await a.end("a1");
  const second = b.start("b1", "part", undefined);
  const state = watch(second);
  await pause(80);
  expect(state.done).toBe(false);
  shell.kill("SIGKILL");
  await exited;
  await second;
});

it("an open approval gives the slot back, and the call takes one again", async () => {
  const [a, b] = [node(), node()];
  await a.start("a1", "part", undefined);
  await a.idle(undefined, async () => {
    await b.start("b1", "part", undefined);
    setTimeout(() => void b.end("b1"), 30);
  });
  const state = watch(b.start("b2", "part", undefined));
  await pause(80);
  expect(state.done).toBe(false);
  await a.end("a1");
  await vi.waitFor(() => expect(state.done).toBe(true));
});

it("stops waiting on abort and after the longest wait", async () => {
  await node().start("a1", "part", undefined);
  const abort = new AbortController();
  const aborted = node().start("b1", "part", abort.signal);
  abort.abort();
  expect(await aborted).toMatchObject({ got: false });
  expect(await node(1, 50).start("c1", "part", undefined)).toMatchObject({ got: false });
});

it("full test runs go one at a time, with room for small commands beside them", async () => {
  const [a, b, c] = [node(3), node(3), node(3)];
  await a.start("a1", "full", undefined);
  const second = b.start("b1", "full", undefined);
  const state = watch(second);
  await c.start("c1", "part", undefined);
  await pause(80);
  expect(state.done).toBe(false);
  await a.end("a1");
  expect(await second).toMatchObject({ got: true });
});

it("a timing waits for every command, and holds back those that come after it", async () => {
  const [a, b, c] = [node(3), node(3), node(3)];
  await a.start("a1", "part", undefined);
  const timing = b.start("b1", "quiet", undefined);
  const timingState = watch(timing);
  await pause(50);
  const later = c.start("c1", "part", undefined);
  const laterState = watch(later);
  await pause(80);
  expect([timingState.done, laterState.done]).toEqual([false, false]);
  await a.end("a1");
  await timing;
  await pause(80);
  expect(laterState.done).toBe(false);
  await b.end("b1");
  await later;
});

it("two nodes that both want quiet while they run something do not wait for each other", async () => {
  const [a, b] = [node(2), node(2)];
  await a.start("a1", "part", undefined);
  await b.start("b1", "part", undefined);
  const both = [a, b].map(async (each, index) => {
    const id = `quiet-${index}`;
    const waited = await each.start(id, "quiet", undefined);
    await each.end(id);
    await each.end(index === 0 ? "a1" : "b1");
    return waited.got;
  });
  expect(await Promise.all(both)).toEqual([true, true]);
});

it("a stopped wait for quiet lets the others go on", async () => {
  const [a, b, c] = [node(2), node(2), node(2)];
  await a.start("a1", "part", undefined);
  const abort = new AbortController();
  const timing = b.start("b1", "quiet", abort.signal);
  await pause(50);
  abort.abort();
  expect(await timing).toMatchObject({ got: false });
  expect(await c.start("c1", "part", undefined)).toMatchObject({ got: true });
});

it("after a timing, a command that still runs keeps only one slot", async () => {
  const [a, b] = [node(2), node(2)];
  await a.start("a1", "part", undefined);
  await a.start("a2", "quiet", undefined);
  const other = b.start("b1", "part", undefined);
  const state = watch(other);
  await pause(80);
  expect(state.done).toBe(false);
  await a.end("a2");
  expect(await other).toMatchObject({ got: true });
});

it("a slot that frees up goes to the waiting timing, not to the small commands after it", async () => {
  const [a, b, timing] = [node(2), node(2), node(2)];
  await a.start("a1", "part", undefined);
  await b.start("b1", "part", undefined);
  const quiet = timing.start("t1", "quiet", undefined);
  await pause(50);
  const later = Array.from({ length: 8 }, () => watch(node(2).start("c1", "part", undefined)));
  await a.end("a1");
  await pause(80);
  expect(later.filter((state) => state.done)).toEqual([]);
  await b.end("b1");
  expect(await quiet).toMatchObject({ got: true });
});

it("a background check and a call of one node share a slot, and lose none", async () => {
  const [a, b] = [node(2), node(2)];
  const [end] = await Promise.all([a.borrow("part", undefined), a.start("a1", "part", undefined)]);
  await b.start("b1", "part", undefined);
  end();
  await a.end("a1");
  await b.end("b1");
  expect(await node(2, 500).start("c1", "quiet", undefined)).toMatchObject({ got: true });
});

it("a check that an edit waits for does not wait for its sibling call", async () => {
  const a = node(1);
  await a.start("a1", "full", undefined);
  const end = await a.borrow("part", undefined);
  expect(end).toBeTypeOf("function");
  end();
});

it("a check that ends while an approval is open gives the slot back", async () => {
  const [a, b] = [node(), node()];
  await a.start("a1", "part", undefined);
  await a.idle(undefined, async () => {
    const end = await a.borrow("part", undefined);
    end();
    expect(await b.start("b1", "part", undefined)).toMatchObject({ got: true });
    await b.end("b1");
  });
});

it("a timing waits for its own node's background check", async () => {
  const a = node(2);
  const end = await a.borrow("part", undefined);
  const timing = a.start("a1", "quiet", undefined);
  const state = watch(timing);
  await pause(80);
  expect(state.done).toBe(false);
  end();
  expect(await timing).toMatchObject({ got: true });
});

it("a timing is refused while a background service of its own node runs", async () => {
  const [a, b] = [node(2), node(2)];
  const end = await a.borrow("part", undefined, "full-tests");
  expect(await a.start("a1", "quiet", undefined)).toEqual({
    ms: 0,
    got: false,
    services: ["full-tests"],
  });
  // The refused timing holds nobody back.
  expect(await b.start("b1", "part", undefined)).toMatchObject({ got: true });
  await b.end("b1");
  end();
  expect(await a.start("a2", "quiet", undefined)).toMatchObject({ got: true });
});

it("a call stopped behind a waiting check stops at once", async () => {
  const [a, b] = [node(), node()];
  await b.start("b1", "part", undefined);
  const check = a.borrow("part", undefined);
  const abort = new AbortController();
  const call = a.start("a1", "part", abort.signal);
  await pause(30);
  abort.abort();
  expect(await call).toMatchObject({ got: false });
  await b.end("b1");
  (await check)();
});
