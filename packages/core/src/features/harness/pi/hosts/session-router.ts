/**
 * Routes what hosts send about a session to the server code that owns its key: a Terminal tab
 * today, tree nodes later. `bind` is the `HostManager`'s `bind` option, so every host connection,
 * new or reattached, reports here.
 */
import type {
  HostToServer,
  ParamsOut,
  PiChild,
  ResultIn,
  SessionEvent,
  ServerToHost,
  SessionStatus,
} from "@pi-canopy/host/protocol/messages";
import { createDeferred } from "@/lib/deferred";
import type { HostConnection } from "./host-client";
import type { HostLostReason } from "./host-manager";

export interface SessionHandler {
  event(event: SessionEvent): void;
  status(status: SessionStatus, detail: string | undefined): void;
  /** The shell commands that run now, by age, after one started or ended. */
  commands?(ages: readonly number[]): void;
  /**
   * The session's host is gone; the session is no longer open anywhere. `exited`: the process
   * died, so a run it had going did not finish.
   */
  lost(reason: HostLostReason): void;
  /** An extension dialog; without this the dialog is refused. */
  dialog?(
    request: ParamsOut<typeof HostToServer, "dialog.request">,
    signal: AbortSignal,
  ): Promise<{ answer: unknown }>;
  /** A canopy tool call from a node's proxy tool; without this the call fails. */
  tool?(
    request: ParamsOut<typeof HostToServer, "canopy.tool">,
    signal: AbortSignal,
  ): Promise<ResultIn<typeof HostToServer, "canopy.tool">>;
  /** `canopy-node`'s hooks; without this they change nothing. */
  hook?(
    request: ParamsOut<typeof HostToServer, "canopy.hook">,
    signal: AbortSignal,
  ): Promise<ResultIn<typeof HostToServer, "canopy.hook">>;
}

/** What the background-runs reader needs from the router: every session's statuses and children. */
export interface BackgroundListener {
  status(sessionKey: string, status: SessionStatus): Promise<void> | void;
  children(sessionKey: string, children: readonly PiChild[]): Promise<void> | void;
}

export interface SessionRouterOptions {
  log: { warn: (fields: object, message: string) => void };
  /** Hears every session's pi children and statuses, owned or not (option1-rewrite.md S42a). */
  background?: BackgroundListener;
}

/**
 * How long a tool call, a hook or a dialog waits for its session's owner. A server that restarted
 * connects to the hosts first and takes the nodes back after, and hosts resend calls as soon as it
 * connects.
 */
const OWNER_WAIT_MS = 30_000;

export class SessionRouter {
  private readonly handlers = new Map<string, SessionHandler>();
  /** Calls that wait for an owner, by session key. */
  private readonly waiting = new Map<string, Set<() => void>>();

  constructor(private readonly options: SessionRouterOptions) {}

  /**
   * Sends `sessionKey`'s events and statuses to `handler` until the returned function runs.
   * Register before `session.open`: the host sends the session's first events before it replies.
   */
  register(sessionKey: string, handler: SessionHandler): () => void {
    if (this.handlers.has(sessionKey))
      throw new Error(`session ${sessionKey} already has a handler`);
    this.handlers.set(sessionKey, handler);
    for (const wake of this.waiting.get(sessionKey) ?? []) wake();
    return () => {
      if (this.handlers.get(sessionKey) === handler) this.handlers.delete(sessionKey);
    };
  }

  /** The session's handler, once it has one; undefined after {@link OWNER_WAIT_MS} or an abort. */
  private async ownerOf(
    sessionKey: string,
    signal: AbortSignal,
  ): Promise<SessionHandler | undefined> {
    if (!this.handlers.has(sessionKey) && !signal.aborted) {
      const waiting = this.waiting.get(sessionKey) ?? new Set();
      this.waiting.set(sessionKey, waiting);
      const owned = createDeferred<void>();
      const wake = () => owned.resolve();
      const timer = setTimeout(wake, OWNER_WAIT_MS);
      timer.unref();
      waiting.add(wake);
      signal.addEventListener("abort", wake, { once: true });
      await owned.promise;
      clearTimeout(timer);
      signal.removeEventListener("abort", wake);
      waiting.delete(wake);
      if (waiting.size === 0) this.waiting.delete(sessionKey);
    }
    return this.handlers.get(sessionKey);
  }

  /** A `session.replay`'s children, for an owner reattaching after a server restart. */
  children(
    sessionKey: string,
    children: ResultIn<typeof ServerToHost, "session.replay">["children"],
  ): void {
    if (children !== undefined) void this.options.background?.children(sessionKey, children);
  }

  /** The `HostManager`'s `onHostLost`: tells each session's owner. */
  hostLost(sessionKeys: readonly string[], reason: HostLostReason): void {
    for (const key of sessionKeys) this.handlers.get(key)?.lost(reason);
  }

  readonly bind = (connection: HostConnection): void => {
    // Events for a key nobody holds (a session from before a restart that no tab reopened yet)
    // are dropped: whoever opens it later reads the file and replays from the host.
    connection.onNotification("session.event", (event) => {
      this.handlers.get(event.sessionKey)?.event(event);
    });
    connection.onNotification("session.status", ({ sessionKey, status, detail }) => {
      void this.options.background?.status(sessionKey, status);
      this.handlers.get(sessionKey)?.status(status, detail);
    });
    connection.onNotification("session.children", ({ sessionKey, children }) => {
      void this.options.background?.children(sessionKey, children);
    });
    connection.onNotification("session.runningCommands", ({ sessionKey, commands }) => {
      this.handlers.get(sessionKey)?.commands?.(commands.map(({ ageMs }) => ageMs));
    });
    // Fire-and-forget extension UI (notify, status, widgets) has no surface yet.
    connection.onNotification("session.ui", () => {});
    // A dialog whose session gets no owner in time is refused, as on a timeout.
    connection.onRequest("dialog.request", async (request, signal) => {
      const handler = await this.ownerOf(request.sessionKey, signal);
      if (handler?.dialog !== undefined) return handler.dialog(request, signal);
      this.options.log.warn(
        { sessionKey: request.sessionKey, kind: request.kind, title: request.title },
        "extension dialog refused: no owner for the session",
      );
      return { answer: null };
    });
    connection.onRequest("canopy.hook", async (request, signal) => {
      const handler = await this.ownerOf(request.sessionKey, signal);
      return handler?.hook?.(request, signal) ?? { messages: [] };
    });
    connection.onRequest("canopy.tool", async (request, signal) => {
      const handler = await this.ownerOf(request.sessionKey, signal);
      if (handler?.tool !== undefined) return handler.tool(request, signal);
      return {
        content: [
          {
            type: "text" as const,
            text: `canopy tool ${request.name} is not available in this session`,
          },
        ],
        isError: true,
      };
    });
  };
}
