/**
 * Routes what hosts send about a session to the server code that owns its key: a Terminal tab
 * today, tree nodes later. `bind` is the `HostManager`'s `bind` option, so every host connection,
 * new or reattached, reports here.
 */
import type { SessionEvent, SessionStatus } from "@pi-canopy/host/protocol/messages";
import type { HostConnection } from "./host-client";

export interface SessionHandler {
  event(event: SessionEvent): void;
  status(status: SessionStatus, detail: string | undefined): void;
  /** The session's host is gone; the session is no longer open anywhere. */
  lost(): void;
}

export interface SessionRouterOptions {
  log: { warn: (fields: object, message: string) => void };
}

export class SessionRouter {
  private readonly handlers = new Map<string, SessionHandler>();

  constructor(private readonly options: SessionRouterOptions) {}

  /**
   * Sends `sessionKey`'s events and statuses to `handler` until the returned function runs.
   * Register before `session.open`: the host sends the session's first events before it replies.
   */
  register(sessionKey: string, handler: SessionHandler): () => void {
    if (this.handlers.has(sessionKey))
      throw new Error(`session ${sessionKey} already has a handler`);
    this.handlers.set(sessionKey, handler);
    return () => {
      if (this.handlers.get(sessionKey) === handler) this.handlers.delete(sessionKey);
    };
  }

  /** The `HostManager`'s `onHostLost`: tells each session's owner. */
  hostLost(sessionKeys: readonly string[]): void {
    for (const key of sessionKeys) this.handlers.get(key)?.lost();
  }

  readonly bind = (connection: HostConnection): void => {
    // Events for a key nobody holds (a session from before a restart that no tab reopened yet)
    // are dropped: whoever opens it later reads the file and replays from the host.
    connection.onNotification("session.event", (event) => {
      this.handlers.get(event.sessionKey)?.event(event);
    });
    connection.onNotification("session.status", ({ sessionKey, status, detail }) => {
      this.handlers.get(sessionKey)?.status(status, detail);
    });
    connection.onNotification("session.ui", () => {});
    // Dialogs become cards in slice 13; until then a dialog is refused, as on a timeout.
    connection.onRequest("dialog.request", ({ sessionKey, kind, title }) => {
      this.options.log.warn({ sessionKey, kind, title }, "extension dialog refused: no card yet");
      return { answer: null };
    });
    connection.onRequest("canopy.hook", () => ({ messages: [] }));
    connection.onRequest("canopy.tool", ({ name }) => ({
      content: [
        { type: "text" as const, text: `canopy tool ${name} is not available in this session` },
      ],
      isError: true,
    }));
  };
}
