/** Forks of a node on the fake harness, over a real git repo. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type ForkRequest, ForkRequestSchema } from "@pi-canopy/shared/threads/thread-requests";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import type { ScriptedStep, ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { createRequestReplays } from "../../create/request-replays";
import type { ThreadRecord } from "../../records/thread-records";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import { createForkThread, forkRole, type ForkThread } from "../fork-thread";

const turn = (...steps: ScriptedStep[]): ScriptedTurn => ({ steps, usage: null });
const HOLD: ScriptedStep = { kind: "hold" };
const pause = () => new Promise((resolve) => setTimeout(resolve, 30));

let fx: NodeFixture;
let forkThread: ForkThread;
afterEach(() => fx.close());

async function boot(harness?: FakeHarness): Promise<void> {
  fx = await createNodeFixture(harness);
  forkThread = createForkThread({
    records: fx.records,
    sent: fx.nodes.sent,
    reads: fx.nodes.reads,
    replays: createRequestReplays({ store: fx.store }),
    sessions: fx.nodes.sessions,
    registry: fx.registry,
    folders: fx.nodes.folders,
    worktrees: fx.worktrees,
  });
}

/** Sends the node a message and waits for its scripted turn to end. */
async function say(threadId: string, text: string): Promise<void> {
  fx.nodes.outbox.post({ key: `say:${text}`, threadId, text });
  await fx.nodes.outbox.flush(fx.headId);
  await vi.waitFor(async () => {
    expect(messagesTo(fx, threadId)).toContain(text);
    expect(await fx.nodes.sessions.isQuiet(threadId)).toBe(true);
  });
}

const fork = (threadId: string, body: Partial<ForkRequest> = {}) =>
  forkThread({
    threadId,
    body: ForkRequestSchema.parse({ requestId: "r1", title: "Try it", ...body }),
  });

function thread(id: string): ThreadRecord {
  const found = fx.records.getThread(id);
  if (found === undefined) throw new Error(`no thread ${id}`);
  return found;
}

function sessionOf(id: string) {
  const { sessionId } = thread(id);
  const session = sessionId === null ? undefined : fx.fake.store.sessions.get(sessionId);
  if (sessionId === null || session === undefined) throw new Error(`${id} has no session`);
  return { ...session, sessionId };
}

describe("fork a node", () => {
  it("copies the conversation up to the row into a node that starts at once", async () => {
    await boot();
    await say(fx.headId, "one");
    const anchor = sessionOf(fx.headId).entries.at(-1);
    await say(fx.headId, "two");
    const { threadId } = await fork(fx.headId, { mode: "discuss", anchorKey: anchor?.key });

    expect(thread(threadId)).toMatchObject({
      parentId: fx.headId,
      role: "discuss",
      mode: "discuss",
      lifecycle: "active",
      brief: null,
      worktreePath: null,
    });
    expect(messagesTo(fx, threadId)).toEqual(["one"]);
    expect(messagesTo(fx, fx.headId)).toEqual(["one", "two"]);
    const session = sessionOf(threadId);
    expect(session.systemPrompt).toContain("You discuss.");
    expect(session.cwd).toBe(thread(fx.headId).worktreePath);
  });

  it("still knows which of the copied messages canopy sent", async () => {
    await boot();
    await say(fx.headId, "[canopy] A note.");
    const { threadId } = await fork(fx.headId, { mode: "discuss" });
    const copied = sessionOf(threadId).entries.find((entry) => entry.kind === "user");
    if (copied?.kind !== "user") throw new Error("nothing was copied");
    expect(fx.nodes.sent.viewOf(threadId, copied)?.body).toMatchObject({ kind: "notice" });
  });

  it("gives a build fork its own worktree, cut from the source's branch", async () => {
    await boot();
    await say(fx.headId, "one");
    const { threadId } = await fork(fx.headId, { mode: "build" });
    const { worktreePath, role } = thread(threadId);
    expect(role).toBe("build");
    if (worktreePath === null) throw new Error("no worktree");
    expect(existsSync(join(worktreePath, "README.md"))).toBe(true);
    expect(worktreePath).not.toBe(thread(fx.headId).worktreePath);
    expect(sessionOf(threadId).cwd).toBe(worktreePath);
    expect(sessionOf(threadId).systemPrompt).toContain("You build.");
  });

  it("makes one fork per request, also when both arrive at once", async () => {
    await boot();
    await say(fx.headId, "one");
    const both = await Promise.all([fork(fx.headId), fork(fx.headId)]);
    expect(both[1]).toEqual(both[0]);
    expect(await fork(fx.headId)).toEqual(both[0]);
    expect(fx.records.listThreads({ treeId: fx.headId })).toHaveLength(2);
  });

  it("refuses with the contract's errors", async () => {
    await boot();
    await expect(fork("t-none")).rejects.toMatchObject({ status: 404 });
    await expect(fork(fx.headId)).rejects.toMatchObject({
      status: 409,
      code: "conflict",
      message: "This node has said nothing yet.",
    });
    await say(fx.headId, "one");
    await expect(fork(fx.headId, { anchorKey: "nope" })).rejects.toMatchObject({
      status: 400,
      code: "bad_request",
    });
    fx.fake.script([turn(HOLD)]);
    fx.nodes.outbox.post({ key: "busy", threadId: fx.headId, text: "busy" });
    await fx.nodes.outbox.flush(fx.headId);
    await expect(fork(fx.headId, { mode: "build" })).rejects.toMatchObject({ code: "conflict" });
    fx.fake.release({ sessionId: sessionOf(fx.headId).sessionId });
    fx.records.updateThread({ id: fx.headId, patch: { lifecycle: "dropped" } });
    await expect(fork(fx.headId)).rejects.toMatchObject({ status: 409, code: "conflict" });
    fx.records.updateThread({ id: fx.headId, patch: { lifecycle: "active" } });
    fx.records.updateTree({
      id: fx.headId,
      patch: { closed: { outcome: "abandoned", reason: null, at: 1 } },
    });
    await expect(fork(fx.headId)).rejects.toMatchObject({ status: 409, code: "conflict" });
    expect(fx.records.listThreads({ treeId: fx.headId, archived: true })).toHaveLength(1);
  });

  it("answers the capability error of a harness that cannot fork", async () => {
    await boot(new FakeHarness({ off: { fork: "No forks here." } }));
    await expect(fork(fx.headId)).rejects.toMatchObject({
      status: 409,
      code: "unsupported",
      message: "No forks here.",
      details: { capability: "fork" },
    });
  });

  it("never makes a lead", () => {
    expect(forkRole({ role: "lead", mode: "discuss" }, undefined)).toBe("discuss");
    expect(forkRole({ role: "lead", mode: "build" }, undefined)).toBe("build");
    expect(forkRole({ role: "build", mode: "build" }, undefined)).toBe("build");
    expect(forkRole({ role: "build", mode: "build" }, "discuss")).toBe("discuss");
  });
});

describe("a user's fork below a child", () => {
  it("is not reminded, does not hold its parent open, and settles when it reports", async () => {
    await boot();
    fx.fake.script([turn({ kind: "text", text: "Reading." })]);
    await callTool(fx, {
      threadId: fx.headId,
      name: "propose_children",
      callId: "propose",
      input: { children: [{ title: "a", brief: "Do a.", mode: "discuss" }] },
    });
    const a = fx.records.listThreads({ treeId: fx.headId }).find((each) => each.title === "a");
    if (a === undefined) throw new Error("no child a");
    await vi.waitFor(async () => {
      expect(messagesTo(fx, a.id)).toEqual(["Do a."]);
      expect(await fx.nodes.sessions.isQuiet(a.id)).toBe(true);
    });
    const { threadId } = await fork(a.id, { mode: "build" });
    await say(threadId, "try the other way");
    await pause();
    expect(messagesTo(fx, threadId)).toEqual(["Do a.", "try the other way"]);

    const report = (id: string) =>
      callTool(fx, {
        threadId: id,
        name: "report",
        callId: `report-${id}`,
        input: { result: "done", text: "ok" },
      });
    await report(a.id);
    fx.nodes.scheduler.wentQuiet(a.id);
    await vi.waitFor(() => expect(thread(a.id).lifecycle).toBe("completed"));
    expect(thread(threadId).lifecycle).toBe("active");

    // `callTool` looks for tools given at start or attach; a restart attaches the fork.
    await fx.nodes.stop();
    const after = await fx.restart();
    after.nodes.start();
    await callTool(after, {
      threadId,
      name: "report",
      callId: "fork",
      input: { result: "done", text: "ok" },
    });
    after.nodes.scheduler.wentQuiet(threadId);
    await vi.waitFor(() => expect(thread(threadId).lifecycle).toBe("completed"));
  });
});
