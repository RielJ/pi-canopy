/**
 * Slice M2-D: `thread.forks` on the `thread` topic (FR-8, FR-10, `ThreadForksMessageSchema`). A
 * real listening server on temp SQLite, the scripted faux provider, and `ws` as the client.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { CreatedThreadResponseSchema } from "@pi-canopy/shared/api/endpoints";
import type { ServerMessage } from "@pi-canopy/shared/sync/messages";
import { WRITE_SUMMARY_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import {
  bootSyncServer,
  callApi,
  createRoot,
  nextRequestId,
  open,
  sendMessage,
  type SyncServer,
  type TestClient,
} from "./testing/sync-server";

let dir: string;
let provider: ScriptedProvider;
const servers: SyncServer[] = [];
const clients: TestClient[] = [];
const ctx = BACKGROUND_CONTEXT;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-forks-"));
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const booted of servers.splice(0)) await booted.server.close();
  await rm(dir, { recursive: true, force: true });
});

async function boot(): Promise<SyncServer> {
  const booted = await bootSyncServer({ dir, provider: provider.provider, sync: {} });
  servers.push(booted);
  return booted;
}

async function client(booted: SyncServer): Promise<TestClient> {
  const opened = await open({ port: booted.port, cookie: booted.cookie });
  clients.push(opened);
  return opened;
}

type ForksMessage = Extract<ServerMessage, { type: "thread.forks" }>;

function forksOf(id: string, match: (message: ForksMessage) => boolean = () => true) {
  return (message: ServerMessage): message is ForksMessage =>
    message.type === "thread.forks" && message.id === id && match(message);
}

function subscribeThread(ws: TestClient, id: string): void {
  ws.send({ type: "subscribe", subscription: { topic: "thread", id } });
}

async function waitIdle(booted: SyncServer, threadId: string): Promise<void> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  await conversation?.waitForIdle(ctx);
}

/** A root that answered one message, so it has an entry to fork at. */
async function answeredRoot(booted: SyncServer): Promise<string> {
  const rootId = await createRoot(booted, "Forks root");
  provider.enqueue(answer("root answer"));
  expect((await sendMessage(booted, rootId, "start")).status).toBe(202);
  await waitIdle(booted, rootId);
  return rootId;
}

async function fork(booted: SyncServer, rootId: string, title: string): Promise<string> {
  const res = await callApi(booted, "POST", `/threads/${rootId}/fork`, {
    requestId: nextRequestId(),
    title,
  });
  expect(res.status).toBe(201);
  return CreatedThreadResponseSchema.parse(res.json).threadId;
}

/** A scripted answer that waits for `release()`: the run stays in flight until then. */
function gatedAnswer(text: string) {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const step = async (): Promise<AssistantMessage> => {
    await gate;
    return answer(text);
  };
  return { step, release: () => release() };
}

/** The status kind of `branchId` in a `thread.forks` message, if it lists the branch. */
function branchStatus(message: ForksMessage, branchId: string): string | undefined {
  return message.groups.flatMap((group) => group.branches).find((branch) => branch.id === branchId)
    ?.status.kind;
}

describe("thread.forks (M2-D)", () => {
  it("sends an empty array right after the first thread.value of a thread with no groups", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted, "No forks");
    const ws = await client(booted);
    subscribeThread(ws, rootId);
    const forks = await ws.next(forksOf(rootId));
    expect(forks).toEqual({ type: "thread.forks", id: rootId, groups: [] });

    const types = ws.frames.map((frame) => frame.message.type);
    const firstValue = types.indexOf("thread.value");
    const firstForks = types.indexOf("thread.forks");
    expect(firstValue).toBeGreaterThanOrEqual(0);
    expect(firstForks).toBe(firstValue + 1);
  });

  it("lists the open group after the first thread.value, and a new fork updates the list", async () => {
    const booted = await boot();
    const rootId = await answeredRoot(booted);
    const first = await fork(booted, rootId, "Option A");
    const ws = await client(booted);
    subscribeThread(ws, rootId);
    const initial = await ws.next(forksOf(rootId));
    const types = ws.frames.map((frame) => frame.message.type);
    expect(types.indexOf("thread.forks")).toBe(types.indexOf("thread.value") + 1);
    expect(initial.groups).toEqual([
      {
        id: expect.any(String),
        anchorEntryId: expect.any(String),
        state: "open",
        settled: 0,
        total: 1,
        branches: [
          {
            id: first,
            title: "Option A",
            kind: "fork",
            status: { kind: "idle" },
            canComplete: true,
            canReopen: false,
            pulled: false,
            waitsOn: [],
          },
        ],
      },
    ]);

    const mark = ws.frames.length;
    const second = await fork(booted, rootId, "Option B");
    const updated = await ws.next(
      forksOf(rootId, (m) => m.groups[0]?.branches.length === 2),
      { start: mark },
    );
    expect(updated.groups).toHaveLength(1);
    expect(updated.groups[0]).toMatchObject({ total: 2, settled: 0 });
    expect(updated.groups[0]?.branches.map((branch) => branch.id)).toEqual([first, second]);
  });

  it("updates the parent's list when a branch's status changes, and on drop", async () => {
    const booted = await boot();
    const rootId = await answeredRoot(booted);
    const branchId = await fork(booted, rootId, "Busy branch");
    const ws = await client(booted);
    subscribeThread(ws, rootId);
    await ws.next(forksOf(rootId));

    const gated = gatedAnswer("branch answer");
    provider.enqueue(gated.step);
    expect((await sendMessage(booted, branchId, "work")).status).toBe(202);
    const busy = await ws.next(forksOf(rootId, (m) => branchStatus(m, branchId) === "discussing"));
    expect(busy.groups[0]?.branches[0]?.canComplete).toBe(true);

    const mark = ws.frames.length;
    gated.release();
    await ws.next(
      forksOf(rootId, (m) => branchStatus(m, branchId) === "needs_you"),
      { start: mark },
    );
    await waitIdle(booted, branchId);

    const dropMark = ws.frames.length;
    const dropped = await callApi(booted, "POST", `/threads/${branchId}/drop`, {
      requestId: nextRequestId(),
      reason: "not needed",
    });
    expect(dropped.status).toBe(200);
    const settled = await ws.next(
      forksOf(rootId, (m) => branchStatus(m, branchId) === "dropped"),
      { start: dropMark },
    );
    expect(settled.groups[0]).toMatchObject({ settled: 1, total: 1 });
    expect(settled.groups[0]?.branches[0]?.canComplete).toBe(false);
  });

  it("does not repeat an unchanged list", async () => {
    const booted = await boot();
    const rootId = await answeredRoot(booted);
    await fork(booted, rootId, "Quiet branch");
    const ws = await client(booted);
    subscribeThread(ws, rootId);
    await ws.next(forksOf(rootId));
    // A run on the root changes the root's status but not its group list.
    provider.enqueue(answer("second answer"));
    await sendMessage(booted, rootId, "again");
    await waitIdle(booted, rootId);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ws.frames.filter((frame) => forksOf(rootId)(frame.message))).toHaveLength(1);
  });

  it("pushes pulled: true for a branch once the parent pulls its summary (W10.2)", async () => {
    const booted = await boot();
    const rootId = await answeredRoot(booted);
    const done = await fork(booted, rootId, "Done branch");
    // A second branch keeps the group open, so completing the first starts no synthesis run.
    await fork(booted, rootId, "Open branch");
    const completed = await callApi(booted, "POST", `/threads/${done}/complete`, {
      requestId: nextRequestId(),
      summary: "Decided.",
    });
    expect(completed.status).toBe(200);
    const ws = await client(booted);
    subscribeThread(ws, rootId);
    const before = await ws.next(forksOf(rootId));
    expect(before.groups[0]?.branches.map((branch) => branch.pulled)).toEqual([false, false]);

    const mark = ws.frames.length;
    const pulled = await callApi(booted, "POST", `/threads/${rootId}/pull`, {
      requestId: nextRequestId(),
      fromThreadId: done,
    });
    expect(pulled.status).toBe(200);
    const after = await ws.next(
      forksOf(rootId, (m) => m.groups[0]?.branches[0]?.pulled === true),
      { start: mark },
    );
    expect(after.groups[0]?.branches.map((branch) => branch.pulled)).toEqual([true, false]);
  });

  it("pushes the group's split state: running, then failed with Retry's requestId (W10.4)", async () => {
    const booted = await boot();
    const rootId = await answeredRoot(booted);
    const ws = await client(booted);
    subscribeThread(ws, rootId);
    await ws.next(forksOf(rootId));

    const gated = gatedAnswer("no split");
    provider.enqueue(gated.step);
    const requestId = nextRequestId();
    const res = await callApi(booted, "POST", `/threads/${rootId}/split`, { requestId });
    expect(res.status).toBe(200);
    const running = await ws.next(forksOf(rootId, (m) => m.groups[0]?.split !== undefined));
    expect(running.groups[0]).toMatchObject({ total: 0, split: { state: "running" } });

    const mark = ws.frames.length;
    gated.release();
    const failed = await ws.next(
      forksOf(rootId, (m) => m.groups[0]?.split?.state === "failed"),
      { start: mark },
    );
    expect(failed.groups[0]?.split).toMatchObject({ state: "failed", requestId });
  });
});

describe("Draft activation (W5.1)", () => {
  it("moves an added branch from Ready to running to Needs you in thread.forks and the graph", async () => {
    const booted = await boot();
    const rootId = await answeredRoot(booted);
    await fork(booted, rootId, "First branch");
    const added = await callApi(booted, "POST", `/threads/${rootId}/branches`, {
      requestId: nextRequestId(),
      title: "Added branch",
      brief: "Goal: try it.",
      mode: "discuss",
    });
    expect(added.status).toBe(201);
    const branchId = CreatedThreadResponseSchema.parse(added.json).threadId;
    const ws = await client(booted);
    subscribeThread(ws, rootId);
    ws.send({ type: "subscribe", subscription: { topic: "graph" } });
    await ws.next(forksOf(rootId, (m) => branchStatus(m, branchId) === "ready"));

    const gated = gatedAnswer("started");
    provider.enqueue(gated.step);
    const mark = ws.frames.length;
    expect((await sendMessage(booted, branchId, "Start.")).status).toBe(202);
    await ws.next(
      forksOf(rootId, (m) => branchStatus(m, branchId) === "discussing"),
      { start: mark },
    );
    await ws.next(
      (message): message is ServerMessage =>
        message.type === "graph.patch" &&
        message.upsertNodes.some((node) => node.id === branchId && node.lifecycle === "active"),
      { start: mark },
    );
    gated.release();
    await ws.next(
      forksOf(rootId, (m) => branchStatus(m, branchId) === "needs_you"),
      { start: mark },
    );
    await waitIdle(booted, branchId);
  });
});

describe("Completing status (M4.2-E)", () => {
  it("shows completing in thread.forks and the graph while the completion turn runs", async () => {
    const booted = await boot();
    const rootId = await answeredRoot(booted);
    const branchId = await fork(booted, rootId, "Finishing branch");
    const ws = await client(booted);
    subscribeThread(ws, rootId);
    ws.send({ type: "subscribe", subscription: { topic: "graph" } });
    await ws.next(forksOf(rootId));

    // The completion turn waits on the gate, then calls write_summary; the parent synthesizes.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.enqueue(async () => {
      await gate;
      return callTools(toolCall(WRITE_SUMMARY_TOOL_NAME, { summary: "Done here." }));
    });
    provider.enqueue(answer("synthesized"));
    const mark = ws.frames.length;
    const res = await callApi(booted, "POST", `/threads/${branchId}/complete`, {
      requestId: nextRequestId(),
    });
    expect(res.status).toBe(200);

    await ws.next(
      forksOf(rootId, (m) => branchStatus(m, branchId) === "completing"),
      {
        start: mark,
      },
    );
    await ws.next(
      (message): message is ServerMessage =>
        message.type === "graph.patch" &&
        message.upsertNodes.some(
          (node) => node.id === branchId && node.status.kind === "completing",
        ),
      { start: mark },
    );
    expect(booted.threads.projection().status(branchId)).toEqual({ kind: "completing" });

    const doneMark = ws.frames.length;
    release();
    await ws.next(
      forksOf(rootId, (m) => branchStatus(m, branchId) === "done"),
      {
        start: doneMark,
      },
    );
    await waitIdle(booted, branchId);
    await waitIdle(booted, rootId);
  });
});
