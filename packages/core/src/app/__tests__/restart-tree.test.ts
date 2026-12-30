/**
 * What a tree keeps over a server restart, with the nodes on real pi hosts. It lives in `app/`
 * because it joins the trees feature and the pi adapter, and nothing in `trees/` names pi.
 */
import { pino } from "pino";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  disposePiFixtures,
  piContractFixture,
} from "@/features/harness/pi/__tests__/pi-contract-fixture";
import type { ScriptedStep, ScriptedTurn } from "@/features/harness/port/contract-fixture";
import type { Harness } from "@/features/harness/port/harness";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { createNodeRuntime, type NodeRuntime } from "@/features/trees/sessions/node-runtime";
import {
  createWorktreeFixture,
  type WorktreeFixture,
} from "@/features/trees/worktrees/__tests__/worktree-testing";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
afterAll(disposePiFixtures);

const CHILD = "t-child";
const turn = (...steps: ScriptedStep[]): ScriptedTurn => ({ steps, usage: null });
const HOLD: ScriptedStep = { kind: "hold" };
const REPORT: ScriptedStep = {
  kind: "toolCall",
  name: "report",
  toolKind: "other",
  paths: [],
  args: { result: "done", text: "Did it." },
  output: "",
};
const REPORTED = `[report from 1A "a" (${CHILD})]\n\nDid it.`;

let fx: WorktreeFixture;
let pi: ReturnType<typeof piContractFixture>;
let nodes: NodeRuntime;

async function boot(harness: Harness): Promise<void> {
  const registry = createHarnessRegistry([{ harness }]);
  await registry.checkHealth(harness.id);
  nodes = createNodeRuntime({
    store: fx.store,
    records: fx.records,
    registry,
    worktrees: fx.worktrees,
    dataDir: fx.dataDir,
    log: pino({ level: "silent" }),
  });
  nodes.start();
}

/** The server goes away and a new one starts over the same records. The pi hosts keep running. */
async function restart(): Promise<void> {
  await nodes.stop();
  await boot(await pi.restart());
}

beforeEach(async () => {
  fx = await createWorktreeFixture();
  pi = piContractFixture();
  await boot(pi.harness);
});
afterEach(async () => {
  await nodes.stop();
  await fx.close();
});

const eventually = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 20_000 });

/** The user messages in the node's session. */
async function messagesTo(threadId: string): Promise<string[]> {
  const sessionId = fx.records.getThread(threadId)?.sessionId;
  if (sessionId === null || sessionId === undefined) return [];
  const transcript = await pi.harness.transcript({ sessionId });
  if (!transcript.ok) throw new Error(`${threadId} has no session`);
  return transcript.value.flatMap((entry) =>
    entry.kind === "user"
      ? entry.parts.flatMap((part) => (part.type === "text" ? part.markdown : []))
      : [],
  );
}

/** Lets the node's held turn go on. */
function release(threadId: string): void {
  const sessionId = fx.records.getThread(threadId)?.sessionId;
  if (sessionId === null || sessionId === undefined) throw new Error(`${threadId} has no session`);
  pi.release({ sessionId });
}

/** Starts a child of the head on its brief. Its first reply is scripted before. */
function startChild(): void {
  fx.records.createThread({
    id: CHILD,
    treeId: fx.headId,
    parentId: fx.headId,
    kind: "fork",
    title: "a",
    mode: "build",
    lifecycle: "draft",
    brief: "Do a.",
  });
  nodes.scheduler.kick(fx.headId);
}

const child = () => {
  const thread = fx.records.getThread(CHILD);
  if (thread === undefined) throw new Error("no child");
  return thread;
};

const activityOfChild = async () => {
  const { sessionId } = child();
  if (sessionId === null) return undefined;
  const activity = await pi.harness.activity({ sessionId });
  return activity.ok ? activity.value.kind : undefined;
};

describe("a child whose turn ends after a restart (F95)", () => {
  it("reports to its parent once and is done", async () => {
    pi.script([turn(HOLD, REPORT)]);
    startChild();
    await eventually(async () => expect(await activityOfChild()).toBe("running"));

    await restart();
    // Attached again by the new server, with its turn still running.
    await eventually(async () => expect(await activityOfChild()).toBe("running"));
    release(CHILD);

    await eventually(() => expect(child().lifecycle).toBe("completed"));
    await eventually(async () => expect(await messagesTo(fx.headId)).toEqual([REPORTED]));
    // Everything on its way has settled after `stop`.
    await restart();
    await nodes.stop();
    expect(await messagesTo(fx.headId)).toEqual([REPORTED]);
  });

  it("is done when it had reported before the restart, and its parent hears it once", async () => {
    pi.script([turn(REPORT, HOLD)]);
    startChild();
    await eventually(async () => expect(await messagesTo(fx.headId)).toEqual([REPORTED]));
    expect(child().lifecycle).toBe("active");

    await restart();
    expect(child().lifecycle).toBe("active");
    release(CHILD);

    await eventually(() => expect(child().lifecycle).toBe("completed"));
    await nodes.stop();
    expect(await messagesTo(fx.headId)).toEqual([REPORTED]);
  });

  it("tells its parent once when it ends without a report", async () => {
    pi.script([turn(HOLD)]);
    startChild();
    await eventually(async () => expect(await activityOfChild()).toBe("running"));

    await restart();
    release(CHILD);

    // It is reminded, goes quiet again, and its parent is told.
    await eventually(async () => expect(await messagesTo(fx.headId)).toHaveLength(1));
    await restart();
    await nodes.stop();
    expect(await messagesTo(CHILD)).toHaveLength(2);
    const told = await messagesTo(fx.headId);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("stopped without a report");
  });
});
