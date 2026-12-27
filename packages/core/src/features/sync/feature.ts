/**
 * WebSocket sync on `/ws`. `ws` in `noServer` mode on the HTTP server's `upgrade` event:
 *
 * - Upgrade: Host, then `Origin`, then the session (`upgrade.ts`). A refusal is a plain HTTP 401,
 *   403 or 404 response on the upgrade; no socket opens.
 * - Frames: JSON text validated with `ClientMessageSchema`. A bad frame gets a `bad_message` error
 *   and the socket stays open. A frame over `maxPayloadBytes` closes it with
 *   `WS_CLOSE.messageTooBig` (`ws` does it).
 * - Topics: `subscribe` and `unsubscribe` go to the {@link TopicRegistry}. A topic nothing
 *   registered answers `unknown_topic`; a handler that throws answers `internal`. Subscribing to a
 *   topic twice restarts it.
 * - Backpressure: a socket whose unwritten bytes pass `maxBufferedBytes` closes with
 *   `WS_CLOSE.slowConsumer`; the client reconnects and resubscribes.
 * - Heartbeat: a ping every `heartbeatMs`; a peer that missed the last pong is terminated. The
 *   session is checked again on each beat; a revoked or expired one closes the socket with
 *   `WS_CLOSE.unauthorized`.
 * - Shutdown (`close`): every subscription stops and every socket closes with
 *   `WS_CLOSE.goingAway`; sockets still open after `closeGraceMs` are terminated.
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import {
  ClientMessageSchema,
  type ServerErrorMessage,
  type ServerMessage,
  type SyncTopic,
  WS_CLOSE,
} from "@pi-canopy/shared/sync/sync";
import { type RawData, type WebSocket, WebSocketServer } from "ws";
import type { ServerFeature } from "@/app/feature";
import type { CanopyAuth } from "@/features/auth/create-auth";
import { getSessionFromRequest } from "@/features/auth/session";
import type { Logger } from "pino";
import { createTopicRegistry, type TopicRegistry, type Unsubscribe } from "./topics";
import {
  decideUpgrade,
  headersOf,
  pathOf,
  refuseUpgrade,
  WS_COMPRESSION,
  WS_PATH,
} from "./upgrade";

/** Client frames are subscribe/unsubscribe only; 16 KiB is far above any valid one. */
export const DEFAULT_MAX_PAYLOAD_BYTES = 16 * 1024;
/** A client this far behind is dropped rather than buffered without bound. */
export const DEFAULT_MAX_BUFFERED_BYTES = 16 * 1024 * 1024;
export const DEFAULT_HEARTBEAT_MS = 30_000;
export const DEFAULT_CLOSE_GRACE_MS = 1_000;

export type SyncFeatureOptions = {
  /** Topics register here, before or after the server starts. Default: a new, empty registry. */
  readonly registry?: TopicRegistry;
  readonly maxPayloadBytes?: number;
  readonly maxBufferedBytes?: number;
  readonly heartbeatMs?: number;
  readonly closeGraceMs?: number;
  /** Whether another feature answers upgrades on `path`. Every other path but `/ws` gets a 404. */
  readonly isTaken?: (path: string) => boolean;
};

export type SyncFeature = ServerFeature & {
  readonly registry: TopicRegistry;
  /** Sockets currently open. */
  clientCount(): number;
};

/** One subscription of one client; `stop` is set once its handler's `subscribe` resolved. */
type Sub = { stopped: boolean; stop?: Unsubscribe };

type Client = {
  readonly ws: WebSocket;
  /** The upgrade request's headers, for the session re-check. */
  readonly headers: Headers;
  readonly subs: Map<string, Sub>;
  /** False from a ping until its pong. */
  alive: boolean;
  checking: boolean;
  /** Bytes sent and not yet written to the socket. */
  unwritten: number;
};

function textOf(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return data.toString("utf8");
}

function errorMessage(
  code: ServerErrorMessage["code"],
  message: string,
  subscription?: SyncTopic,
): ServerErrorMessage {
  return { type: "error", code, message, ...(subscription === undefined ? {} : { subscription }) };
}

/** A subscription's key: zod returns object keys in schema order, so equal topics match. */
function subKey(subscription: SyncTopic): string {
  return JSON.stringify(subscription);
}

export function createSyncFeature(options: SyncFeatureOptions = {}): SyncFeature {
  const registry = options.registry ?? createTopicRegistry();
  const maxPayload = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  const maxBuffered = options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const closeGraceMs = options.closeGraceMs ?? DEFAULT_CLOSE_GRACE_MS;

  const clients = new Set<Client>();
  let closing = false;
  let stop: (() => Promise<void>) | undefined;

  function stopSub(sub: Sub): void {
    sub.stopped = true;
    sub.stop?.();
  }

  function detach(client: Client): void {
    if (!clients.delete(client)) return;
    for (const sub of client.subs.values()) stopSub(sub);
    client.subs.clear();
  }

  function drop(client: Client, code: number, reason: string): void {
    detach(client);
    client.ws.close(code, reason);
  }

  function send({ client, message, log }: { client: Client; message: ServerMessage; log: Logger }) {
    if (client.ws.readyState !== client.ws.OPEN) return;
    const text = JSON.stringify(message);
    const bytes = Buffer.byteLength(text);
    client.unwritten += bytes;
    // The callback runs once the frame is written to the socket, or with an error when it never is.
    client.ws.send(text, () => {
      client.unwritten -= bytes;
    });
    if (client.unwritten > maxBuffered) {
      log.warn({ unwritten: client.unwritten }, "dropping a slow WebSocket client");
      drop(client, WS_CLOSE.slowConsumer, "slow consumer");
    }
  }

  async function subscribe({
    client,
    subscription,
    log,
  }: {
    client: Client;
    subscription: SyncTopic;
    log: Logger;
  }): Promise<void> {
    const key = subKey(subscription);
    const previous = client.subs.get(key);
    if (previous !== undefined) stopSub(previous);
    const sub: Sub = { stopped: false };
    const started = registry.start(subscription, (message) => {
      if (!sub.stopped) send({ client, message, log });
    });
    if (started === undefined) {
      client.subs.delete(key);
      send({
        client,
        message: errorMessage(
          "unknown_topic",
          `No such topic: ${subscription.topic}`,
          subscription,
        ),
        log,
      });
      return;
    }
    client.subs.set(key, sub);
    try {
      const stopFn = await started;
      // Unsubscribed, replaced or disconnected while `subscribe` ran: stop it at once.
      if (sub.stopped) stopFn();
      else sub.stop = stopFn;
    } catch (err) {
      log.error({ err, topic: subscription.topic }, "sync topic subscribe failed");
      sub.stopped = true;
      if (client.subs.get(key) === sub) client.subs.delete(key);
      send({
        client,
        message: errorMessage("internal", "Subscription failed", subscription),
        log,
      });
    }
  }

  function unsubscribe({ client, subscription }: { client: Client; subscription: SyncTopic }) {
    const key = subKey(subscription);
    const sub = client.subs.get(key);
    if (sub === undefined) return;
    stopSub(sub);
    client.subs.delete(key);
  }

  async function onFrame({ client, data, log }: { client: Client; data: RawData; log: Logger }) {
    let json: unknown;
    try {
      json = JSON.parse(textOf(data));
    } catch {
      send({ client, message: errorMessage("bad_message", "Frame is not JSON"), log });
      return;
    }
    const parsed = ClientMessageSchema.safeParse(json);
    if (!parsed.success) {
      send({ client, message: errorMessage("bad_message", "Not a subscribe or unsubscribe"), log });
      return;
    }
    const message = parsed.data;
    if (message.type === "subscribe") {
      await subscribe({ client, subscription: message.subscription, log });
    } else {
      unsubscribe({ client, subscription: message.subscription });
    }
  }

  /** Close the client with `unauthorized` if its session was revoked or expired. */
  async function checkSession({
    client,
    auth,
    log,
  }: {
    client: Client;
    auth: CanopyAuth;
    log: Logger;
  }): Promise<void> {
    if (client.checking) return;
    client.checking = true;
    try {
      const { session } = await getSessionFromRequest({ auth, headers: client.headers });
      if (session === null && clients.has(client)) {
        drop(client, WS_CLOSE.unauthorized, "session expired or revoked");
      }
    } catch (err) {
      // A failed check (e.g. the auth database is busy) keeps the socket; the next beat retries.
      log.warn({ err }, "WebSocket session check failed");
    } finally {
      client.checking = false;
    }
  }

  return {
    name: "sync",
    registry,
    clientCount: () => clients.size,

    listening({ server, auth, network, log }) {
      const allowedHosts = new Set(network.allowedHosts);
      const trustedOrigins = new Set(network.trustedOrigins);
      const wss = new WebSocketServer({
        noServer: true,
        maxPayload,
        perMessageDeflate: WS_COMPRESSION,
      });
      const pendingCookies = new WeakMap<IncomingMessage, readonly string[]>();
      wss.on("headers", (headers, req) => {
        for (const cookie of pendingCookies.get(req) ?? []) headers.push(`Set-Cookie: ${cookie}`);
      });

      function accept(ws: WebSocket, headers: Headers): void {
        const client: Client = {
          ws,
          headers,
          subs: new Map(),
          alive: true,
          checking: false,
          unwritten: 0,
        };
        clients.add(client);
        ws.on("pong", () => {
          client.alive = true;
        });
        ws.on("message", (data) => {
          void onFrame({ client, data, log }).catch((err: unknown) => {
            log.error({ err }, "WebSocket frame failed");
          });
        });
        ws.on("close", () => detach(client));
        ws.on("error", (err) => log.debug({ err }, "WebSocket error"));
      }

      const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        const path = pathOf(req.url);
        if (path !== undefined && options.isTaken?.(path) === true) return;
        socket.on("error", (err) => log.debug({ err }, "upgrade socket error"));
        if (path !== WS_PATH) {
          refuseUpgrade(socket, { kind: "refuse", status: 404, reason: "Not Found" });
          return;
        }
        void upgrade({ req, socket, head }).catch((err: unknown) => {
          log.error({ err }, "WebSocket upgrade failed");
          socket.destroy();
        });
      };

      async function upgrade({
        req,
        socket,
        head,
      }: {
        req: IncomingMessage;
        socket: Duplex;
        head: Buffer;
      }): Promise<void> {
        const decision = await decideUpgrade({ req, auth, allowedHosts, trustedOrigins });
        // Shutdown may have started while the session check ran.
        if (closing) {
          refuseUpgrade(socket, { kind: "refuse", status: 403, reason: "Server is shutting down" });
          return;
        }
        if (decision.kind === "refuse") {
          refuseUpgrade(socket, decision);
          return;
        }
        pendingCookies.set(req, decision.setCookie);
        const headers = headersOf(req);
        wss.handleUpgrade(req, socket, head, (ws) => accept(ws, headers));
      }

      server.on("upgrade", onUpgrade);
      const heartbeat = setInterval(() => {
        for (const client of clients) {
          if (!client.alive) {
            detach(client);
            client.ws.terminate();
            continue;
          }
          client.alive = false;
          client.ws.ping();
          void checkSession({ client, auth, log });
        }
      }, heartbeatMs);
      heartbeat.unref();

      stop = async () => {
        closing = true;
        server.off("upgrade", onUpgrade);
        clearInterval(heartbeat);
        const sockets = [...clients].map((client) => client.ws);
        const closed = sockets.map(
          (ws) =>
            new Promise<void>((resolve) => {
              if (ws.readyState === ws.CLOSED) resolve();
              else ws.once("close", () => resolve());
            }),
        );
        // `detach` removes the client from the set being iterated; deleting the current element is safe.
        for (const client of clients) {
          detach(client);
          client.ws.close(WS_CLOSE.goingAway, "server shutting down");
        }
        const timer = setTimeout(() => {
          for (const ws of sockets) ws.terminate();
        }, closeGraceMs);
        await Promise.all(closed);
        clearTimeout(timer);
        await new Promise<void>((resolve) => wss.close(() => resolve()));
      };
    },

    async close() {
      closing = true;
      await stop?.();
    },
  };
}
