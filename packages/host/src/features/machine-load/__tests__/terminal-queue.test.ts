import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MachineSlots } from "../machine-slots";
import { NodeLoad } from "../node-load";
import { type MayStart, serveTerminalQueue } from "../terminal-queue";

let dir: string;
const closers: (() => Promise<unknown>)[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "canopy-slots-"));
});
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
  rmSync(dir, { recursive: true, force: true });
});

const slots = () => new MachineSlots({ dir, count: 1, pollMs: 10 });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function terminal() {
  const input = new PassThrough();
  const replies: MayStart[] = [];
  const served = serveTerminalQueue({
    lines: createInterface({ input }),
    answer: (reply) => replies.push(reply),
    slots: slots(),
  });
  const close = () => {
    input.end();
    return served;
  };
  closers.push(close);
  return {
    close,
    send: (asked: object) => input.write(`${JSON.stringify(asked)}\n`),
    started: () => replies.map(({ id }) => id),
    replies,
  };
}

function canopyNode(): NodeLoad {
  const node = new NodeLoad({ slots: slots(), shellPollMs: 20 });
  closers.push(() => node.close());
  return node;
}

it("a test run in a terminal waits for a canopy node, and the node for the terminal", async () => {
  const [node, tab] = [canopyNode(), terminal()];
  await node.start("n1", "full", undefined);
  tab.send({ op: "start", id: "t1", command: "just test" });
  await pause(80);
  expect(tab.started()).toEqual([]);

  await node.end("n1");
  await vi.waitFor(() => expect(tab.started()).toEqual(["t1"]));
  expect(tab.replies[0]?.command).toMatch(/^echo \$\$ >\S+; just test$/);

  let isNodeOn = false;
  void node.start("n2", "full", undefined).then(() => (isNodeOn = true));
  await pause(80);
  expect(isNodeOn).toBe(false);
  tab.send({ op: "end", id: "t1" });
  await vi.waitFor(() => expect(isNodeOn).toBe(true));
});

it("a light command starts at once and unchanged", async () => {
  await canopyNode().start("n1", "full", undefined);
  const tab = terminal();
  tab.send({ op: "start", id: "t1", command: "git status" });
  await vi.waitFor(() => expect(tab.replies).toEqual([{ id: "t1" }]));
});

it("a caller that stops waiting gets no slot, and leaves none taken", async () => {
  const [node, tab] = [canopyNode(), terminal()];
  await node.start("n1", "full", undefined);
  tab.send({ op: "start", id: "t1", command: "just test" });
  tab.send({ op: "borrow", id: "t2", command: "tsc --noEmit" });
  await pause(50);
  tab.send({ op: "end", id: "t1" });
  tab.send({ op: "end", id: "t2" });
  await pause(50);
  await node.end("n1");
  await pause(80);
  expect(tab.started()).toEqual([]);
  expect((await canopyNode().start("n2", "full", undefined)).got).toBe(true);
});

it("a timing beside a service of its own session is refused, and names the service", async () => {
  const tab = terminal();
  tab.send({ op: "borrow", id: "s1", command: "just test", service: "full-tests" });
  await vi.waitFor(() => expect(tab.started()).toEqual(["s1"]));
  tab.send({ op: "start", id: "t1", command: "CANOPY_QUIET=1 just bench" });
  await vi.waitFor(() => expect(tab.started()).toEqual(["s1", "t1"]));
  expect(tab.replies[1]?.refused).toContain("full-tests");
  expect(tab.replies[1]?.command).toBeUndefined();
});

it("a heavy command that also waits for another session is refused and takes no slot", async () => {
  const tab = terminal();
  tab.send({ op: "start", id: "t1", command: "just test && canopy send abc done --wait" });
  tab.send({ op: "start", id: "t2", command: "CANOPY_QUIET=1 just bench; canopy wait abc" });
  await vi.waitFor(() => expect(tab.replies).toHaveLength(2));
  for (const reply of tab.replies) expect(reply.refused).toContain("call of its own");
  // The other session gets its turn, and the wait by itself is allowed.
  await canopyNode().start("n1", "full", undefined);
  tab.send({ op: "start", id: "t3", command: "canopy wait abc" });
  await vi.waitFor(() => expect(tab.replies.at(-1)).toEqual({ id: "t3" }));
});

it("a session that closes gives its slot back", async () => {
  const tab = terminal();
  tab.send({ op: "borrow", id: "t1", command: "tsc --noEmit" });
  await vi.waitFor(() => expect(tab.started()).toEqual(["t1"]));
  await tab.close();
  expect((await canopyNode().start("n1", "quiet", undefined)).got).toBe(true);
});
