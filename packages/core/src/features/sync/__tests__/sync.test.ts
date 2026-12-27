import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ServerMessage,
  ServerMessageSchema,
  type SyncTopic,
  WS_CLOSE,
} from "@pi-canopy/shared/sync/sync";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createSyncFeature, type SyncFeature } from "../feature";

type Socket = {
  readonly ws: WebSocket;
  readonly messages: ServerMessage[];
  /** Resolves with the `count`-th message received, parsed with `ServerMessageSchema`. */
  nextMessage(count?: number): Promise<ServerMessage>;
  closed: Promise<{ code: number }>;
};

function track(ws: WebSocket): Socket {
  const messages: ServerMessage[] = [];
  const waiters: (() => void)[] = [];
  ws.on("message", (data) => {
    messages.push(ServerMessageSchema.parse(JSON.parse(data.toString("utf8"))));
    for (const waiter of waiters.splice(0)) waiter();
  });
  const closed = new Promise<{ code: number }>((resolve) =>
    ws.once("close", (code) => resolve({ code })),
  );
  return {
    ws,
    messages,
    closed,
    async nextMessage(count = 1) {
      while (messages.length < count) await new Promise<void>((resolve) => waiters.push(resolve));
      const message = messages[count - 1];
      if (message === undefined) throw new Error("no message");
      return message;
    },
  };
}

const PROJECTS: SyncTopic = { topic: "projects" };

describe("sync socket", () => {
  let dir: string;
  let server: CanopyServer;
  let sync: SyncFeature;
  let port: number;
  const sockets: WebSocket[] = [];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "core-sync-"));
    sync = createSyncFeature({ closeGraceMs: 200 });
    server = await bootTestServer({
      dir,
      features: [sync],
      port: 0,
      trustedOrigins: [TEST_ORIGIN],
    });
    ({ port } = await server.listen());
  });
  afterEach(async () => {
    for (const ws of sockets.splice(0)) ws.terminate();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });

  function connect(headers: Record<string, string>): Promise<Socket> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    sockets.push(ws);
    return new Promise((resolve, reject) => {
      const socket = track(ws);
      ws.once("open", () => resolve(socket));
      ws.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
      ws.once("error", reject);
    });
  }

  async function signedIn(): Promise<Socket> {
    const { cookie } = await pair(server);
    return connect({ origin: TEST_ORIGIN, cookie });
  }

  it("refuses an upgrade without a session", async () => {
    await expect(connect({ origin: TEST_ORIGIN })).rejects.toThrow("HTTP 401");
  });

  it("refuses an upgrade from an untrusted origin", async () => {
    const { cookie } = await pair(server);
    await expect(connect({ origin: "http://evil.example", cookie })).rejects.toThrow("HTTP 403");
  });

  it("accepts the origin the request was sent to, and no other port of this host (F181)", async () => {
    const { cookie } = await pair(server);
    await expect(connect({ origin: `http://127.0.0.1:${port}`, cookie })).resolves.toBeDefined();
    // A preview's page: same host, another port.
    await expect(connect({ origin: "http://127.0.0.1:7431", cookie })).rejects.toThrow("HTTP 403");
  });

  it("subscribes to a registered topic and relays its messages, parsed by ServerMessageSchema", async () => {
    const stopped: SyncTopic[] = [];
    sync.registry.register("projects", {
      subscribe(params, send) {
        send({ type: "projects.needsYou", projects: [{ projectId: "p1", needsYou: 2 }] });
        queueMicrotask(() => send({ type: "projects.needsYou", projects: [] }));
        return () => void stopped.push(params);
      },
    });
    const socket = await signedIn();
    socket.ws.send(JSON.stringify({ type: "subscribe", subscription: PROJECTS }));
    expect(await socket.nextMessage(1)).toEqual({
      type: "projects.needsYou",
      projects: [{ projectId: "p1", needsYou: 2 }],
    });
    expect(await socket.nextMessage(2)).toEqual({ type: "projects.needsYou", projects: [] });

    socket.ws.send(JSON.stringify({ type: "unsubscribe", subscription: PROJECTS }));
    await expect.poll(() => stopped).toEqual([PROJECTS]);
  });

  it("offers compression, and a big message arrives whole", async () => {
    const projects = Array.from({ length: 2_000 }, (_, n) => ({ projectId: `p${n}`, needsYou: n }));
    sync.registry.register("projects", {
      subscribe(_params, send) {
        send({ type: "projects.needsYou", projects });
        return () => undefined;
      },
    });
    const socket = await signedIn();
    expect(socket.ws.extensions).toContain("permessage-deflate");
    socket.ws.send(JSON.stringify({ type: "subscribe", subscription: PROJECTS }));
    expect(await socket.nextMessage(1)).toEqual({ type: "projects.needsYou", projects });
  });

  it("stops a client's subscriptions when it disconnects", async () => {
    let stops = 0;
    sync.registry.register("projects", {
      subscribe: () => () => void (stops += 1),
    });
    const socket = await signedIn();
    socket.ws.send(JSON.stringify({ type: "subscribe", subscription: PROJECTS }));
    await expect.poll(() => sync.clientCount()).toBe(1);
    // Let the subscribe resolve before leaving.
    await new Promise((resolve) => setTimeout(resolve, 50));
    socket.ws.close();
    await socket.closed;
    await expect.poll(() => stops).toBe(1);
    await expect.poll(() => sync.clientCount()).toBe(0);
  });

  it("answers a topic nothing registered with unknown_topic and keeps the socket open", async () => {
    const socket = await signedIn();
    socket.ws.send(JSON.stringify({ type: "subscribe", subscription: PROJECTS }));
    expect(await socket.nextMessage()).toEqual({
      type: "error",
      code: "unknown_topic",
      message: "No such topic: projects",
      subscription: PROJECTS,
    });
    expect(socket.ws.readyState).toBe(WebSocket.OPEN);
  });

  it("answers internal when a topic's subscribe throws", async () => {
    sync.registry.register("projects", {
      subscribe: () => {
        throw new Error("boom");
      },
    });
    const socket = await signedIn();
    socket.ws.send(JSON.stringify({ type: "subscribe", subscription: PROJECTS }));
    expect(await socket.nextMessage()).toMatchObject({ type: "error", code: "internal" });
  });

  it("answers bad_message for a frame that is not a client message", async () => {
    const socket = await signedIn();
    socket.ws.send("not json");
    expect(await socket.nextMessage(1)).toMatchObject({ type: "error", code: "bad_message" });
    socket.ws.send(JSON.stringify({ type: "subscribe", subscription: { topic: "nope" } }));
    expect(await socket.nextMessage(2)).toMatchObject({ type: "error", code: "bad_message" });
    expect(socket.ws.readyState).toBe(WebSocket.OPEN);
  });

  it("closes a socket that sends a frame over the payload limit", async () => {
    const socket = await signedIn();
    socket.ws.send("x".repeat(20 * 1024));
    expect((await socket.closed).code).toBe(WS_CLOSE.messageTooBig);
  });

  it("closes open sockets with goingAway when the server closes", async () => {
    const socket = await signedIn();
    await server.close();
    expect((await socket.closed).code).toBe(WS_CLOSE.goingAway);
  });
});
