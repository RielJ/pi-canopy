/**
 * The host's side of the socket: one server connection at a time (a restarted server replaces the
 * old one), every request routed to the session registry, and events forwarded while a server is
 * connected. Events sent while no server is connected stay in each session's replay buffer.
 */
import { existsSync, unlinkSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import {
  connectProtocol,
  ProtocolError,
  type ProtocolConnection,
} from "@/features/protocol/connection";
import { MAX_SOCKET_PATH_BYTES } from "@/features/protocol/host-record";
import {
  HOST_ERROR,
  type HostClass,
  HostToServer,
  type ResultIn,
  type SessionEvent,
  ServerToHost,
} from "@/features/protocol/messages";
import type { SendDialog } from "@/features/sessions/dialogs/host-dialogs";
import type {
  SendCanopyHook,
  SendCanopyTool,
  SessionRegistry,
  StatusUpdate,
  ChildrenUpdate,
  CommandsUpdate,
  UiUpdate,
} from "@/features/sessions/session-registry";
import { HOST_PROTOCOL_VERSION } from "@/features/protocol/versions";

type HostConnection = ProtocolConnection<typeof HostToServer, typeof ServerToHost>;
type HelloPi = ResultIn<typeof ServerToHost, "host.hello">["pi"];

export interface RegistrySinks {
  onEvent: (event: SessionEvent) => void;
  onStatus: (update: StatusUpdate) => void;
  onChildren: (update: ChildrenUpdate) => void;
  onCommands: (update: CommandsUpdate) => void;
  onUi: (update: UiUpdate) => void;
  sendDialog: SendDialog;
  sendTool: SendCanopyTool;
  sendHook: SendCanopyHook;
}

export interface HostServerOptions {
  hostId: string;
  hostClass: HostClass;
  socketPath: string;
  pi: HelloPi;
  createRegistry: (sinks: RegistrySinks) => SessionRegistry;
  /** Called when `host.drain` flips the host to draining. */
  onDrain?: () => void;
  /**
   * The host should stop: `host.shutdown`, or a draining host whose last session closed. Called
   * after the reply is sent.
   */
  onShutdown: (graceful: boolean) => void;
}

export interface HostServer {
  readonly registry: SessionRegistry;
  readonly draining: boolean;
  /** `Date.now()` from when no server has been connected; undefined while one is. */
  readonly awaySince: number | undefined;
  /** Stops listening, drops the connection and removes the socket file. Sessions stay open. */
  close(): Promise<void>;
}

export async function startHostServer(options: HostServerOptions): Promise<HostServer> {
  const { socketPath } = options;
  if (Buffer.byteLength(socketPath) > MAX_SOCKET_PATH_BYTES) {
    throw new Error(
      `socket path is ${Buffer.byteLength(socketPath)} bytes, over the ${MAX_SOCKET_PATH_BYTES}-byte limit: ${socketPath}`,
    );
  }
  // Host ids are unique per spawn, so a file here is left over from a host that died.
  if (existsSync(socketPath)) unlinkSync(socketPath);

  let current: HostConnection | undefined;
  let awaySince: number | undefined = Date.now();
  let draining = false;
  const registry = options.createRegistry({
    onEvent: (event) => current?.notify("session.event", event),
    onStatus: (update) => current?.notify("session.status", update),
    onChildren: (update) => current?.notify("session.children", update),
    onCommands: (update) => current?.notify("session.runningCommands", update),
    onUi: (update) => current?.notify("session.ui", update),
    sendDialog: (params, signal) => current?.request("dialog.request", params, { signal }),
    sendTool: (params, signal) => current?.request("canopy.tool", params, { signal }),
    sendHook: (params, signal) => current?.request("canopy.hook", params, { signal }),
  });
  const later = (fn: () => void) => setImmediate(fn);
  const exitIfDrained = () => {
    if (draining && registry.size === 0) later(() => options.onShutdown(true));
  };

  const attach = (socket: Socket) => {
    current?.dispose();
    const conn: HostConnection = connectProtocol(socket, {
      outgoing: HostToServer,
      incoming: ServerToHost,
    });
    current = conn;
    awaySince = undefined;
    conn.onClose(() => {
      if (current !== conn) return;
      current = undefined;
      awaySince = Date.now();
    });

    conn.onRequest("host.hello", () => ({
      hostId: options.hostId,
      hostClass: options.hostClass,
      protocolVersion: HOST_PROTOCOL_VERSION,
      pid: process.pid,
      pi: options.pi,
      draining,
      sessions: registry.summaries(),
    }));
    conn.onRequest("session.open", (params) => {
      if (draining) {
        throw new ProtocolError(
          HOST_ERROR.draining,
          `draining: ${options.hostId} opens no new sessions`,
        );
      }
      return registry.open(params);
    });
    conn.onRequest("host.stats", () => ({ rssBytes: process.memoryUsage.rss() }));
    conn.onRequest("session.prompt", (params) => registry.prompt(params));
    conn.onRequest("session.steer", (params) => registry.steer(params));
    conn.onRequest("session.followUp", (params) => registry.followUp(params));
    conn.onRequest("session.hasRequest", (params) => registry.hasRequest(params));
    conn.onRequest("session.abort", (params) => registry.abort(params));
    conn.onRequest("session.endCommands", (params) => registry.endCommands(params));
    conn.onRequest("session.replay", (params) => registry.replay(params));
    conn.onRequest("session.commands", (params) => registry.commands(params));
    conn.onRequest("models.list", (params) => registry.models(params));
    conn.onRequest("models.forFolder", (params) => registry.modelsForFolder(params));
    conn.onRequest("extensions.support", () => registry.extensionSupport());
    conn.onRequest("sessions.list", (params) => registry.listSessions(params));
    conn.onRequest("session.setModel", (params) => registry.setModel(params));
    conn.onRequest("session.setPolicy", (params) => registry.setPolicy(params));
    conn.onRequest("session.setThinking", (params) => registry.setThinking(params));
    conn.onRequest("session.compact", (params) => registry.compact(params));
    conn.onRequest("dialog.answer", ({ dialogId, answer }) => ({
      delivered: registry.answerDialog(dialogId, answer),
    }));
    conn.onRequest("session.close", async (params) => {
      const result = await registry.close(params);
      exitIfDrained();
      return result;
    });
    conn.onRequest("host.drain", () => {
      if (!draining) {
        draining = true;
        options.onDrain?.();
      }
      exitIfDrained();
      return { ok: true as const };
    });
    conn.onRequest("host.shutdown", ({ graceful }) => {
      later(() => options.onShutdown(graceful));
      return { ok: true as const };
    });
  };

  const server: Server = createServer(attach);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    registry,
    get draining() {
      return draining;
    },
    get awaySince() {
      return awaySince;
    },
    async close() {
      await current?.end();
      current = undefined;
      // `server.close` removes the socket file itself once it stops listening.
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
