/**
 * The outbox end to end: SQLite rows, the dispatcher, the pi engine, and a host simulator that
 * keeps request markers the way the real host does (`packages/host/.../sessions/requests.ts`, which
 * has its own tests against a real pi session). "Crash" here means closing the store and dropping
 * the connection, then starting again on the same database file.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectProtocol, type ProtocolConnection } from "@pi-canopy/host/protocol/connection";
import { HostToServer, ServerToHost } from "@pi-canopy/host/protocol/messages";
import { afterEach, describe, expect, it } from "vitest";
import type { HostConnection } from "@/features/engine/hosts/host-client";
import type { NodeDelivery, NodeRunState } from "@/features/engine/ports/node-engine";
import { createPiNodeEngine, type PiNodeSessions } from "@/features/engine/ports/node-engine-pi";
import { openStore, type Store } from "@/features/store/open-store";
import { createOutboxDispatcher } from "./dispatcher";
import { createOutbox, enqueueDeliveries } from "./outbox";
import { startOutbox } from "./reconciler";

type HostEnd = ProtocolConnection<typeof HostToServer, typeof ServerToHost>;

/** Fails the test run: an unexpected dispatcher error becomes an unhandled rejection. */
const fail = (error: unknown) => {
  throw error;
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "canopy-outbox-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function open(path: string): Promise<Store> {
  const store = await openStore({
    path,
    onListenerError: (error) => {
      throw error;
    },
  });
  cleanups.push(() => {
    try {
      store.close();
    } catch {
      // Closed by the test already.
    }
  });
  return store;
}

/** Writes outbox rows the way `SqliteTreeStore` does: in one transaction, told on commit. */
function enqueue(store: Store, ...deliveries: NodeDelivery[]): void {
  store.transaction((tx) => enqueueDeliveries(tx, deliveries, 0));
}

function rows(store: Store): Array<{ request_id: unknown; state: unknown; attempts: unknown }> {
  return store.db
    .prepare("SELECT request_id, state, attempts FROM outbox ORDER BY id")
    .all()
    .map(({ request_id, state, attempts }) => ({ request_id, state, attempts }));
}

const msg = (requestId: string, nodeId = "n1"): NodeDelivery => ({
  nodeId,
  requestId,
  kind: "prompt",
  text: `text ${requestId}`,
});

/**
 * A host that outlives server restarts. `accepted` is what pi got, in order; markers make a resend
 * a no-op. `next` lets a test change how the next request ends.
 */
class HostSim {
  readonly accepted: Array<{
    method: string;
    requestId: string;
    text: string;
    whenBusy?: string;
  }> = [];
  private readonly markers = new Set<string>();
  /** How the next message request ends after pi accepted it. */
  next: "ack" | "hang" | "refuse" = "ack";
  /** Runs once, after the next accepted request is marked and before its ack. */
  afterMark: (() => void) | undefined;
  private readonly socketDir = tempDir();
  private server: Server | undefined;
  private ends: HostEnd[] = [];

  /** Listens and returns a fresh server-side connection, like a server (re)connecting. */
  async connect(): Promise<HostConnection> {
    const path = join(this.socketDir, `h${this.ends.length}.sock`);
    const server = createServer();
    this.server = server;
    cleanups.push(() => server.close());
    const accepted = new Promise<Socket>((resolve) => server.once("connection", resolve));
    await new Promise<void>((resolve) => server.listen(path, resolve));
    const socket = createConnection(path);
    await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
    const hostEnd: HostEnd = connectProtocol(await accepted, {
      outgoing: HostToServer,
      incoming: ServerToHost,
    });
    for (const method of ["session.prompt", "session.steer", "session.followUp"] as const) {
      hostEnd.onRequest(method, (params) => this.message(method, params));
    }
    hostEnd.onRequest("session.abort", () => ({ ok: true as const }));
    this.ends.push(hostEnd);
    const connection: HostConnection = connectProtocol(socket, {
      outgoing: ServerToHost,
      incoming: HostToServer,
    });
    cleanups.push(
      () => hostEnd.dispose(),
      () => connection.dispose(),
    );
    return connection;
  }

  private async message(
    method: string,
    { requestId, text, whenBusy }: { requestId: string; text: string; whenBusy?: string },
  ) {
    const mode = this.next;
    this.next = "ack";
    if (mode === "refuse") throw new Error("pi refused the prompt");
    if (!this.markers.has(requestId)) {
      this.markers.add(requestId);
      this.accepted.push({
        method,
        requestId,
        text,
        ...(whenBusy === undefined ? {} : { whenBusy }),
      });
    }
    const afterMark = this.afterMark;
    this.afterMark = undefined;
    afterMark?.();
    if (mode === "hang") await new Promise<never>(() => undefined);
    return { ok: true as const };
  }
}

function sessionsOver(connection: HostConnection, known = ["n1", "n2"]): PiNodeSessions {
  const state = async (nodeId: string): Promise<NodeRunState | undefined> =>
    known.includes(nodeId) ? "idle" : undefined;
  return {
    state,
    async ensureOpen(nodeId) {
      if (!known.includes(nodeId)) throw new Error(`unknown node ${nodeId}`);
      return { connection, sessionKey: nodeId };
    },
    openNow: (nodeId) => (known.includes(nodeId) ? { connection, sessionKey: nodeId } : undefined),
  };
}

/** Resolves once `check` holds, polling the event loop (the dispatcher runs on its own). */
async function until(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("outbox", () => {
  it("delivers each node's rows in order after the commit and marks them sent", async () => {
    const host = new HostSim();
    const store = await open(join(tempDir(), "canopy.sqlite"));
    const runtime = startOutbox({
      onError: fail,
      store,
      engine: createPiNodeEngine(sessionsOver(await host.connect())),
    });
    cleanups.push(() => runtime.stop());

    enqueue(store, { ...msg("a1"), whenBusy: "steer" }, msg("b1", "n2"), {
      ...msg("a2"),
      kind: "followUp",
    });
    await until(() => rows(store).every((row) => row.state === "sent"));

    expect(host.accepted.filter((m) => m.requestId.startsWith("a"))).toEqual([
      { method: "session.prompt", requestId: "a1", text: "text a1", whenBusy: "steer" },
      { method: "session.followUp", requestId: "a2", text: "text a2" },
    ]);
    expect(host.accepted.map((m) => m.requestId).toSorted()).toEqual(["a1", "a2", "b1"]);
  });

  describe("crash matrix: each case ends with one delivery and the row sent", () => {
    it("server dies after the commit, before the send", async () => {
      const host = new HostSim();
      const path = join(tempDir(), "canopy.sqlite");
      const before = await open(path);
      enqueue(before, msg("r1"));
      before.close();

      const after = await open(path);
      const runtime = startOutbox({
        onError: fail,
        store: after,
        engine: createPiNodeEngine(sessionsOver(await host.connect())),
      });
      cleanups.push(() => runtime.stop());
      await until(() => rows(after)[0]?.state === "sent");

      expect(host.accepted.map((m) => m.requestId)).toEqual(["r1"]);
    });

    it("server dies after the send, before the host's ack", async () => {
      const host = new HostSim();
      const path = join(tempDir(), "canopy.sqlite");
      const before = await open(path);
      const first = await host.connect();
      const firstRun = startOutbox({
        // The dying server's pass fails on its closed store; that is the crash, not a bug.
        onError: () => undefined,
        store: before,
        engine: createPiNodeEngine(sessionsOver(first)),
      });
      host.next = "hang";
      enqueue(before, msg("r1"));
      await until(() => host.accepted.length === 1);
      // The server dies: its connection and store go away with the row still pending.
      firstRun.stop();
      first.dispose();
      before.close();

      const after = await open(path);
      expect(rows(after)).toEqual([{ request_id: "r1", state: "pending", attempts: 0 }]);
      const runtime = startOutbox({
        onError: fail,
        store: after,
        engine: createPiNodeEngine(sessionsOver(await host.connect())),
      });
      cleanups.push(() => runtime.stop());
      await until(() => rows(after)[0]?.state === "sent");

      expect(host.accepted.map((m) => m.requestId)).toEqual(["r1"]);
    });

    it("server dies after the host marked the request, before the store update", async () => {
      const host = new HostSim();
      const path = join(tempDir(), "canopy.sqlite");
      const before = await open(path);
      const errors: unknown[] = [];
      const sessions = sessionsOver(await host.connect());
      // The host marks the request and acks it, but the server's database is gone by the time
      // the ack arrives, so `markSent` fails.
      host.afterMark = () => before.close();
      const firstRun = startOutbox({
        store: before,
        engine: createPiNodeEngine(sessions),
        onError: (e) => errors.push(e),
      });
      enqueue(before, msg("r1"));
      await until(() => errors.length > 0);
      firstRun.stop();

      const after = await open(path);
      expect(rows(after)).toEqual([{ request_id: "r1", state: "pending", attempts: 0 }]);
      const runtime = startOutbox({
        store: after,
        engine: createPiNodeEngine(sessions),
        onError: fail,
      });
      cleanups.push(() => runtime.stop());
      await until(() => rows(after)[0]?.state === "sent");

      expect(host.accepted.map((m) => m.requestId)).toEqual(["r1"]);
    });
  });

  it("holds a node's later rows back until a failed row goes through", async () => {
    const host = new HostSim();
    const store = await open(join(tempDir(), "canopy.sqlite"));
    const outbox = createOutbox({ store });
    const dispatcher = createOutboxDispatcher({
      onError: fail,
      store,
      outbox,
      engine: createPiNodeEngine(sessionsOver(await host.connect())),
      retryDelayMs: () => 20,
    });
    cleanups.push(() => dispatcher.stop());

    host.next = "refuse";
    enqueue(store, msg("r1"), msg("r2"), msg("other", "n2"));
    await until(() => rows(store).every((row) => row.state === "sent"));

    expect(host.accepted.filter((m) => m.requestId !== "other").map((m) => m.requestId)).toEqual([
      "r1",
      "r2",
    ]);
    expect(rows(store)[0]).toEqual({ request_id: "r1", state: "sent", attempts: 1 });
  });

  it("says whether a node still has an unsent row", async () => {
    const store = await open(join(tempDir(), "canopy.sqlite"));
    const outbox = createOutbox({ store });
    enqueue(store, msg("a1"), msg("b1", "n2"));
    expect(outbox.hasPending("n2")).toBe(true);
    const b1 = outbox.pending().find((row) => row.delivery.nodeId === "n2");
    if (b1 === undefined) throw new Error("no row for n2");
    outbox.markSent(b1.id);
    expect(outbox.hasPending("n2")).toBe(false);
    expect(outbox.hasPending("nobody")).toBe(false);
  });

  it("gives up on a row after the last attempt, or at once for an unknown node", async () => {
    const host = new HostSim();
    const store = await open(join(tempDir(), "canopy.sqlite"));
    const gaveUp: string[] = [];
    const dispatcher = createOutboxDispatcher({
      onError: fail,
      store,
      outbox: createOutbox({ store }),
      engine: createPiNodeEngine(sessionsOver(await host.connect())),
      maxAttempts: 1,
      onGiveUp: (row) => gaveUp.push(row.delivery.requestId),
    });
    cleanups.push(() => dispatcher.stop());

    host.next = "refuse";
    enqueue(store, msg("r1"), msg("r2"), msg("lost", "gone"));
    await until(() => rows(store).every((row) => row.state !== "pending"));

    expect(gaveUp.toSorted()).toEqual(["lost", "r1"]);
    expect(rows(store).map((row) => row.state)).toEqual(["failed", "sent", "failed"]);
    expect(host.accepted.map((m) => m.requestId)).toEqual(["r2"]);
  });

  it("sends a row waiting for its retry at once on reconcile", async () => {
    const host = new HostSim();
    const store = await open(join(tempDir(), "canopy.sqlite"));
    const runtime = startOutbox({
      onError: fail,
      store,
      engine: createPiNodeEngine(sessionsOver(await host.connect())),
      retryDelayMs: () => 60_000,
    });
    cleanups.push(() => runtime.stop());

    host.next = "refuse";
    enqueue(store, msg("r1"));
    await until(() => rows(store)[0]?.attempts === 1);
    await runtime.reconcile();

    expect(rows(store)[0]?.state).toBe("sent");
  });
});
