/**
 * Slice M1.7 acceptance tests: a real listening server (auth, threads, runs, sync) on temp SQLite,
 * the scripted faux provider, and `ws` as the client (spec §5.5, FR-27..FR-29, AC-8, AC-9).
 */
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { type ServerMessage, WS_CLOSE } from "@pi-canopy/shared/sync/messages";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import {
  bootSyncServer,
  connect,
  createRoot,
  open,
  sendMessage,
  type SyncServer,
  type TestClient,
} from "./testing/sync-server";
import { createThreadMirror, parseView, type ThreadMirror } from "./testing/thread-mirror";

let dir: string;
let provider: ScriptedProvider;
const servers: SyncServer[] = [];
const clients: TestClient[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-sync-"));
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const booted of servers.splice(0)) await booted.server.close();
  await rm(dir, { recursive: true, force: true });
});

async function boot(sync: Parameters<typeof bootSyncServer>[0]["sync"] = {}) {
  const booted = await bootSyncServer({ dir, provider: provider.provider, sync });
  servers.push(booted);
  return booted;
}

async function client(booted: SyncServer): Promise<TestClient> {
  const opened = await open({ port: booted.port, cookie: booted.cookie });
  clients.push(opened);
  return opened;
}

function isError(message: ServerMessage): message is Extract<ServerMessage, { type: "error" }> {
  return message.type === "error";
}

describe("AC-8: the upgrade checks Origin, then the session", () => {
  it("refuses no cookie, a foreign Origin, a missing Origin, a foreign Host and other paths", async () => {
    const booted = await boot();
    const { port, cookie, token } = booted;
    const cases = {
      noCookie: await connect({ port }),
      badCookie: await connect({ port, cookie: "better-auth.session_token=nope" }),
      foreignOrigin: await connect({ port, cookie, origin: "http://evil.example" }),
      missingOrigin: await connect({ port, cookie, origin: null }),
      foreignHost: await connect({ port, cookie, options: { headers: { host: "evil.example" } } }),
      otherPath: await connect({ port, cookie, path: "/api/ws" }),
    };
    const statuses = Object.fromEntries(
      Object.entries(cases).map(([name, attempt]) => [
        name,
        attempt.kind === "refused" ? attempt.status : "open",
      ]),
    );
    expect(statuses).toEqual({
      noCookie: 401,
      badCookie: 401,
      foreignOrigin: 403,
      missingOrigin: 403,
      foreignHost: 403,
      otherPath: 404,
    });
    expect(booted.sync.clientCount()).toBe(0);

    const withCookie = await connect({ port, cookie });
    const withBearer = await connect({ port, bearer: token });
    expect([withCookie.kind, withBearer.kind]).toEqual(["open", "open"]);
    for (const attempt of [withCookie, withBearer]) {
      if (attempt.kind === "open") clients.push(attempt.client);
    }
    expect(booted.sync.clientCount()).toBe(2);
  });
});

describe("client frames", () => {
  it("answers bad JSON and bad shapes with bad_message and keeps the socket open", async () => {
    const booted = await boot();
    const ws = await client(booted);
    ws.send("{not json");
    ws.send({ type: "subscribe", subscription: { topic: "nope" } });
    ws.send({ type: "subscribe", subscription: { topic: "thread", id: "1", from: "x1" } });
    ws.send({ type: "subscribe", subscription: { topic: "thread", id: "999999" } });
    await ws.next((m): m is ServerMessage => m.type === "error" && m.code === "not_found");
    const errors = ws.frames.flatMap((f) => (isError(f.message) ? [f.message.code] : []));
    expect(errors).toEqual(["bad_message", "bad_message", "bad_message", "not_found"]);
    expect(ws.ws.readyState).toBe(ws.ws.OPEN);

    ws.send({ type: "subscribe", subscription: { topic: "graph" } });
    const patch = await ws.next((m) => m.type === "graph.patch");
    expect(patch).toMatchObject({ type: "graph.patch", reset: true, upsertNodes: [] });
  });

  it("closes the socket with messageTooBig on a frame over maxPayload", async () => {
    const booted = await boot({ maxPayloadBytes: 1024 });
    const ws = await client(booted);
    ws.send({ type: "subscribe", subscription: { topic: "graph", rootId: "x".repeat(2048) } });
    expect((await ws.closed).code).toBe(WS_CLOSE.messageTooBig);
  });
});

// ---- thread topic helpers ----

const ctx = BACKGROUND_CONTEXT;

function subscribeThread(ws: TestClient, id: string, from?: number): void {
  ws.send({
    type: "subscribe",
    subscription: { topic: "thread", id, ...(from === undefined ? {} : { from: String(from) }) },
  });
}

async function conversationOf(booted: SyncServer, threadId: string) {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${threadId}`);
  return conversation;
}

/** The server's final state as the wire carries it: every entry, and the current docs. */
async function serverState(booted: SyncServer, threadId: string) {
  const conversation = await conversationOf(booted, threadId);
  await conversation.waitForIdle(ctx);
  const page = await conversation.entries({ order: "ascending" }, 1000, undefined, ctx);
  const watch = await conversation.watch(ctx);
  const docs = watch.value.docs;
  await watch.stop();
  const wire: unknown = JSON.parse(JSON.stringify({ entries: page.items, docs }));
  return wire;
}

function mirrorState(mirror: ThreadMirror) {
  return { entries: mirror.entries(), docs: mirror.view?.docs };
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

function feedUntil(ws: TestClient, mirror: ThreadMirror, done: () => boolean) {
  return vi.waitFor(
    () => {
      mirror.feed(ws.frames);
      if (!done()) throw new Error("not yet");
    },
    { timeout: 5_000, interval: 5 },
  );
}

/** Feed until the mirror equals the server's final state; returns both for the assertion. */
async function converge(
  booted: SyncServer,
  threadId: string,
  ws: TestClient,
  mirror: ThreadMirror,
) {
  const expected = await serverState(booted, threadId);
  await vi.waitFor(
    () => {
      mirror.feed(ws.frames);
      expect(JSON.parse(JSON.stringify(mirrorState(mirror)))).toEqual(expected);
    },
    { timeout: 5_000, interval: 10 },
  );
  return expected;
}

function mentions(text: string) {
  return (entry: { id: number }) => JSON.stringify(entry).includes(text);
}

describe("AC-9 / FR-27: the thread topic streams a run to every subscriber", () => {
  // The 250 ms AC-9 bound is a timing budget: `app/acceptance/ac-9-sync.bench.test.ts` (`just bench`).
  it("two clients get the run after the commit and rebuild the server's value", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    const [a, b] = [await client(booted), await client(booted)];
    const [mirrorA, mirrorB] = [createThreadMirror(threadId), createThreadMirror(threadId)];
    subscribeThread(a, threadId);
    subscribeThread(b, threadId);
    await a.next((m) => m.type === "thread.value");
    await b.next((m) => m.type === "thread.value");

    // The reference clock: an in-process watch on the same conversation sees each commit first.
    const conversation = await conversationOf(booted, threadId);
    const reference = await conversation.watch(ctx);
    let committedAt: number | undefined;
    const ANSWER = "streamed answer for both tabs";
    reference.start(async (call) => {
      if (call.kind !== "value" || committedAt !== undefined) return;
      if (call.value.entries.some(mentions(ANSWER))) committedAt = performance.now();
    });

    provider.enqueue(answer(ANSWER));
    expect((await sendMessage(booted, threadId, "hello from tab A")).status).toBe(202);
    await feedUntil(a, mirrorA, () => mirrorA.firstSeen(mentions(ANSWER)) !== undefined);
    await feedUntil(b, mirrorB, () => mirrorB.firstSeen(mentions(ANSWER)) !== undefined);
    await vi.waitFor(() => expect(committedAt).toBeDefined());
    await reference.stop();

    expect(mirrorA.firstSeen(mentions(ANSWER))).toBeDefined();
    expect(mirrorB.firstSeen(mentions(ANSWER))).toBeDefined();

    const expected = await converge(booted, threadId, a, mirrorA);
    await converge(booted, threadId, b, mirrorB);
    expect(mirrorState(mirrorB)).toEqual(mirrorState(mirrorA));
    expect(mirrorA.opsFrames).toBeGreaterThan(0);
    expect(mirrorB.opsFrames).toBeGreaterThan(0);
    expect(JSON.stringify(expected)).toContain("hello from tab A");
  });

  it("FR-28: two concurrent sends on one thread both land, and both clients see both", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    const [a, b] = [await client(booted), await client(booted)];
    const [mirrorA, mirrorB] = [createThreadMirror(threadId), createThreadMirror(threadId)];
    subscribeThread(a, threadId);
    subscribeThread(b, threadId);
    await a.next((m) => m.type === "thread.value");
    await b.next((m) => m.type === "thread.value");

    provider.enqueue(answer("first answer"), answer("second answer"));
    const sends = await Promise.all([
      sendMessage(booted, threadId, "send from tab A"),
      sendMessage(booted, threadId, "send from tab B"),
    ]);
    expect(sends.map((res) => res.status)).toEqual([202, 202]);

    const expected = JSON.stringify(await converge(booted, threadId, a, mirrorA));
    await converge(booted, threadId, b, mirrorB);
    expect(expected).toContain("send from tab A");
    expect(expected).toContain("send from tab B");
  });

  it("FR-29: a client that drops mid-run resumes with from and rebuilds the final value", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    const mirror = createThreadMirror(threadId);
    const first = await client(booted);
    subscribeThread(first, threadId);
    await first.next((m) => m.type === "thread.value");

    const gated = gatedAnswer("answer that finished while offline");
    provider.enqueue(gated.step);
    await sendMessage(booted, threadId, "question before the drop");
    await feedUntil(
      first,
      mirror,
      () => mirror.firstSeen(mentions("question before the drop")) !== undefined,
    );
    await first.close();
    clients.splice(clients.indexOf(first), 1);

    // While offline: the run finishes and another one runs.
    gated.release();
    provider.enqueue(answer("second answer while offline"));
    await sendMessage(booted, threadId, "question while offline");
    await (await conversationOf(booted, threadId)).waitForIdle(ctx);

    const newest = mirror.newest();
    if (newest === undefined) throw new Error("mirror saw no entry");
    const second = await client(booted);
    mirror.reconnected();
    subscribeThread(second, threadId, newest + 1);
    const resumed = await second.next(
      (m): m is Extract<ServerMessage, { type: "thread.value" }> => m.type === "thread.value",
    );
    // Only what was missed: the resumed window starts right after the newest entry the client had.
    const resumedIds = parseView(resumed.value).entries.map((entry) => entry.id);
    expect(resumedIds.length).toBeGreaterThan(0);
    expect(resumedIds.every((id) => id > newest)).toBe(true);

    const expected = JSON.stringify(await converge(booted, threadId, second, mirror));
    expect(expected).toContain("answer that finished while offline");
    expect(expected).toContain("second answer while offline");
  });

  it("FR-29: a from more than 100 entries behind gets a fresh thread.value of the newest entries, not ops", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    const conversation = await conversationOf(booted, threadId);
    const appended = await booted.server.harness.commit(async (tx) => {
      const ids: number[] = [];
      for (let i = 0; i < 150; i += 1) {
        const entry = await tx.appendEntry(conversation.id, {
          kind: "canopy.test.message",
          model: [{ role: "user", content: `filler ${i}`, timestamp: Date.now() }],
        });
        ids.push(entry.id);
      }
      return ids;
    }, ctx);
    const from = appended[0];
    const newest = appended.at(-1);
    if (from === undefined || newest === undefined) throw new Error("nothing appended");

    const ws = await client(booted);
    subscribeThread(ws, threadId, from);
    const first = await ws.next(
      (m): m is Extract<ServerMessage, { type: "thread.value" | "thread.ops" }> =>
        m.type === "thread.value" || m.type === "thread.ops",
    );
    expect(first.type).toBe("thread.value");
    if (first.type !== "thread.value") return;
    const view = parseView(first.value);
    const ids = view.entries.map((entry) => entry.id);
    // Too far behind for the window (max 100): the newest `min` (50) entries, with the gap before.
    expect(ids).toHaveLength(50);
    expect(ids.at(-1)).toBe(newest);
    expect(ids[0]).toBeGreaterThan(from);
    expect(view.before).toBeDefined();
    expect(view.before).toBeGreaterThan(from);
  });

  it("stops relaying after unsubscribe", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    const ws = await client(booted);
    subscribeThread(ws, threadId);
    await ws.next((m) => m.type === "thread.value");
    ws.send({ type: "unsubscribe", subscription: { topic: "thread", id: threadId } });
    // Frames are handled in order: the graph reset arrives after the unsubscribe took effect.
    ws.send({ type: "subscribe", subscription: { topic: "graph" } });
    await ws.next((m) => m.type === "graph.patch");
    const before = ws.frames.length;
    provider.enqueue(answer("nobody listens"));
    await sendMessage(booted, threadId, "after unsubscribe");
    await (await conversationOf(booted, threadId)).waitForIdle(ctx);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const threadFrames = ws.frames
      .slice(before)
      .filter((f) => f.message.type.startsWith("thread."));
    expect(threadFrames).toEqual([]);
  });
});

// ---- graph topic ----

type GraphPatch = Extract<ServerMessage, { type: "graph.patch" }>;

function isPatch(message: ServerMessage): message is GraphPatch {
  return message.type === "graph.patch";
}

function patchWith(match: (patch: GraphPatch) => boolean) {
  return (message: ServerMessage): message is GraphPatch => isPatch(message) && match(message);
}

describe("graph topic", () => {
  it("sends graph.patch when a root is created and when its status changes, scoped by root", async () => {
    const booted = await boot();
    const rootA = await createRoot(booted, "Root A");
    const all = await client(booted);
    const scoped = await client(booted);
    all.send({ type: "subscribe", subscription: { topic: "graph" } });
    scoped.send({ type: "subscribe", subscription: { topic: "graph", rootId: rootA } });
    const resetAll = await all.next(patchWith((p) => p.reset));
    const resetScoped = await scoped.next(patchWith((p) => p.reset));
    expect(resetAll.upsertNodes.map((node) => node.id)).toEqual([rootA]);
    expect(resetScoped).toMatchObject({ rootId: rootA, upsertNodes: [{ id: rootA }] });

    // A new root reaches the unscoped client only.
    const mark = scoped.frames.length;
    const rootB = await createRoot(booted, "Root B");
    const created = await all.next(patchWith((p) => p.upsertNodes.some((n) => n.id === rootB)));
    expect(created).toMatchObject({
      reset: false,
      upsertNodes: [
        { id: rootB, rootId: rootB, kind: "head", label: "HEAD", title: "Root B", unblocks: 0 },
      ],
    });
    expect(created.upsertNodes[0]?.modelShortName).toBe("faux-1");
    // Both clients flush in the same turn; give it one more before checking the scoped one.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(scoped.frames.slice(mark).filter((f) => isPatch(f.message))).toEqual([]);

    // A run on root A changes its status: both clients see it.
    const gated = gatedAnswer("status answer");
    provider.enqueue(gated.step);
    await sendMessage(booted, rootA, "make root A busy");
    const busy = (p: GraphPatch) =>
      p.upsertNodes.some((n) => n.id === rootA && n.status.kind === "discussing");
    const busyAll = await all.next(patchWith(busy));
    const afterBusy = all.frames.length;
    await scoped.next(patchWith(busy));
    expect(busyAll.upsertNodes.find((n) => n.id === rootA)?.status.kind).toBe("discussing");

    gated.release();
    // The default Needs-you mode is `text`: a finished turn leaves the root Needs you.
    const settled = (p: GraphPatch) =>
      p.upsertNodes.some((n) => n.id === rootA && n.status.kind === "needs_you");
    await all.next(patchWith(settled), { start: afterBusy });
  });
});

// ---- connection lifecycle ----

describe("connection lifecycle", () => {
  it("drops a client whose send buffer passes the limit with slowConsumer", async () => {
    // The frame just sent counts until its write callback runs, so a small frame over a small
    // limit drops the client every time, however fast the socket drains.
    const booted = await boot({ maxBufferedBytes: 4 * 1024 });
    const threadId = await createRoot(booted);
    provider.enqueue(answer("short"));
    // One entry of 8 KiB: its `thread.value` frame alone is past the 4 KiB limit.
    await sendMessage(booted, threadId, "x".repeat(8 * 1024));
    await (await conversationOf(booted, threadId)).waitForIdle(ctx);
    const slow = await client(booted);
    const healthy = await client(booted);
    healthy.send({ type: "subscribe", subscription: { topic: "graph" } });
    await healthy.next(isPatch);
    subscribeThread(slow, threadId);
    expect((await slow.closed).code).toBe(WS_CLOSE.slowConsumer);
    expect(healthy.ws.readyState).toBe(healthy.ws.OPEN);
  });

  it("closes a socket whose session is revoked with unauthorized within one heartbeat", async () => {
    const heartbeatMs = 50;
    const booted = await boot({ heartbeatMs });
    const ws = await client(booted);
    ws.send({ type: "subscribe", subscription: { topic: "graph" } });
    await ws.next(isPatch);
    // Still open across a few beats while the session is valid.
    await new Promise((resolve) => setTimeout(resolve, heartbeatMs * 3));
    expect(ws.ws.readyState).toBe(ws.ws.OPEN);

    await booted.server.auth.api.revokeSessions({
      headers: new Headers({ authorization: `Bearer ${booted.token}` }),
    });
    const revokedAt = performance.now();
    const { code } = await ws.closed;
    expect(code).toBe(WS_CLOSE.unauthorized);
    // One beat, plus the session lookup and the close handshake.
    expect(performance.now() - revokedAt).toBeLessThan(heartbeatMs + 250);
    expect(booted.sync.clientCount()).toBe(0);
  });

  it("terminates a peer that stops answering pings", async () => {
    // Beats are driven by hand: only the heartbeat's `setInterval` is faked, so sockets stay real
    // and a slow machine cannot make the live peer's pong miss a beat.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const heartbeatMs = 1_000;
      const booted = await boot({ heartbeatMs });
      const dead = await open({
        port: booted.port,
        cookie: booted.cookie,
        options: { autoPong: false },
      });
      clients.push(dead);
      const alive = await client(booted);

      // Beat 1 pings both. The live peer pongs before it sees the ping, and the server handles
      // frames in order, so its answer to a later subscribe proves it has the pong.
      const pinged = once(alive.ws, "ping");
      vi.advanceTimersByTime(heartbeatMs);
      await pinged;
      alive.send({ type: "subscribe", subscription: { topic: "graph" } });
      await alive.next(isPatch);

      // Beat 2: the peer that missed its pong is terminated; the live one is pinged again.
      vi.advanceTimersByTime(heartbeatMs);
      expect((await dead.closed).code).toBe(1006);
      expect(alive.ws.readyState).toBe(alive.ws.OPEN);
      expect(booted.sync.clientCount()).toBe(1);

      // Close while the fake `clearInterval` is still installed, so it clears the fake beat.
      for (const opened of clients.splice(0)) await opened.close();
      for (const server of servers.splice(0)) await server.server.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes every socket with goingAway on shutdown, fast", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    const a = await client(booted);
    const b = await client(booted);
    subscribeThread(a, threadId);
    b.send({ type: "subscribe", subscription: { topic: "graph" } });
    await a.next((m) => m.type === "thread.value");
    await b.next(isPatch);

    const started = performance.now();
    await booted.server.close();
    servers.splice(servers.indexOf(booted), 1);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect([(await a.closed).code, (await b.closed).code]).toEqual([
      WS_CLOSE.goingAway,
      WS_CLOSE.goingAway,
    ]);
    expect(booted.sync.clientCount()).toBe(0);
  });
});
