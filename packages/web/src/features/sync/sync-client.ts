import {
  ServerMessageSchema,
  WS_CLOSE,
  type ClientMessage,
  type GraphTopic,
} from "@pi-canopy/shared/sync/messages";
import ReconnectingWebSocket, { type CloseEvent } from "partysocket/ws";
import { createStore, type StoreApi } from "zustand/vanilla";
import { createGraphSync, graphKey, type GraphSync } from "./graph-store";
import { createThreadSync, type ThreadSync } from "./thread-store";

/**
 * `connecting` until the first open; `reconnecting` after a drop that will retry; `auth-lost` after
 * 4401/4403 (the pair screen takes over); `failed` after 1009 (a client bug, reported, no retry).
 */
export type SyncStatus = "connecting" | "open" | "reconnecting" | "auth-lost" | "failed" | "closed";

export type SyncState = {
  readonly status: SyncStatus;
  /** Why the socket stopped for good (`failed`), readable as is. */
  readonly error: string | undefined;
};

export type SyncClientOptions = {
  /** The `/ws` URL, read on every (re)connect. */
  readonly url: string | (() => string);
  /** The session is gone (4401) or the origin was refused (4403): clear it and show pairing. */
  readonly onAuthLost: () => void;
  /** Backoff bounds; tests shorten them. */
  readonly minReconnectDelayMs?: number;
  readonly maxReconnectDelayMs?: number;
};

export type ThreadSubscription = {
  readonly thread: ThreadSync;
  /** Drop this reference; the last one unsubscribes. */
  release(): void;
};

export type GraphSubscription = {
  readonly graph: GraphSync;
  /** Drop this reference; the last one unsubscribes. */
  release(): void;
};

export type SyncClient = {
  readonly state: StoreApi<SyncState>;
  /** The store for a thread, created on first use. Pure: subscribing is `retain`. */
  thread(id: string): ThreadSync;
  /** Subscribe `sync`'s topic (ref-counted per thread id); returns its release. */
  retain(sync: ThreadSync): () => void;
  /** `thread` plus `retain`. */
  subscribeThread(id: string): ThreadSubscription;
  /** The store for a graph topic (undefined `rootId` = every root), created on first use. */
  graph(rootId: string | undefined): GraphSync;
  /** Subscribe `graph`'s topic (ref-counted per topic); returns its release. */
  retainGraph(graph: GraphSync): () => void;
  /** `graph` plus `retainGraph`. */
  subscribeGraph(rootId: string | undefined): GraphSubscription;
  /** Open the socket (it starts closed). Again after `close()`, reconnects. */
  connect(): void;
  close(): void;
};

/** Close codes after which reconnecting cannot help (see `WS_CLOSE`). */
const TERMINAL_CODES: ReadonlySet<number> = new Set([
  WS_CLOSE.unauthorized,
  WS_CLOSE.forbiddenOrigin,
  WS_CLOSE.messageTooBig,
]);

/** The same-origin `/ws` URL; Vite proxies it in dev (spec §5.4). */
export function defaultSyncUrl(): string {
  const scheme = window.location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${window.location.host}/ws`;
}

/**
 * One WebSocket per tab (partysocket's `ReconnectingWebSocket`). Each open resubscribes every
 * thread topic with `from` set to its transcript's `resume`, so a reconnect only sends what was
 * missed (FR-29), and every graph topic, whose first patch is a `reset`. Subscribes are sent only while open; nothing is queued across a drop.
 */
export function createSyncClient(options: SyncClientOptions): SyncClient {
  const state = createStore<SyncState>()(() => ({ status: "connecting", error: undefined }));
  /** Thread stores by id; a store outlives a quick release and retain (React StrictMode). */
  const known = new Map<string, ThreadSync>();
  /** Subscribed thread ids and their reference counts. */
  const retained = new Map<string, number>();
  /** Graph stores by `graphKey`, and the subscribed keys' reference counts. */
  const knownGraphs = new Map<string, GraphSync>();
  const retainedGraphs = new Map<string, number>();

  const socket = new ReconnectingWebSocket(options.url, undefined, {
    minReconnectionDelay: options.minReconnectDelayMs ?? 500,
    maxReconnectionDelay: options.maxReconnectDelayMs ?? 10_000,
    maxEnqueuedMessages: 0,
    startClosed: true,
    shouldReconnectOnClose: (event: CloseEvent) => !TERMINAL_CODES.has(event.code),
  });

  function threadFor(id: string): ThreadSync | undefined {
    return retained.has(id) ? known.get(id) : undefined;
  }

  function send(message: ClientMessage): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  }

  function subscribe(sync: ThreadSync): void {
    const from = sync.resumeFrom();
    send({
      type: "subscribe",
      subscription: { topic: "thread", id: sync.id, ...(from === undefined ? {} : { from }) },
    });
  }

  function graphTopic(graph: GraphSync): GraphTopic {
    return graph.rootId === undefined
      ? { topic: "graph" }
      : { topic: "graph", rootId: graph.rootId };
  }

  function graphFor(rootId: string | undefined): GraphSync | undefined {
    const key = graphKey(rootId);
    return retainedGraphs.has(key) ? knownGraphs.get(key) : undefined;
  }

  socket.addEventListener("open", () => {
    state.setState({ status: "open", error: undefined });
    for (const id of retained.keys()) {
      const sync = known.get(id);
      if (sync !== undefined) subscribe(sync);
    }
    // The server answers each with a `reset: true` patch, so nothing missed needs replaying.
    for (const key of retainedGraphs.keys()) {
      const graph = knownGraphs.get(key);
      if (graph !== undefined) send({ type: "subscribe", subscription: graphTopic(graph) });
    }
  });

  socket.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (typeof event.data !== "string") return;
    let json: unknown;
    try {
      json = JSON.parse(event.data);
    } catch {
      return;
    }
    const parsed = ServerMessageSchema.safeParse(json);
    if (!parsed.success) return;
    const message = parsed.data;
    switch (message.type) {
      case "thread.value":
        threadFor(message.id)?.applyValue(message.value);
        return;
      case "thread.ops":
        threadFor(message.id)?.applyOps(message.ops);
        return;
      case "thread.forks":
        threadFor(message.id)?.applyForks(message.groups);
        return;
      case "thread.plans":
        threadFor(message.id)?.applyPlans(message.plans);
        return;
      case "next.rows":
        graphFor(message.rootId)?.applyNextRows(message.rows);
        return;
      case "error":
        if (message.subscription?.topic === "thread") {
          threadFor(message.subscription.id)?.fail(message.message);
        } else if (message.subscription?.topic === "graph") {
          graphFor(message.subscription.rootId)?.fail(message.message);
        }
        return;
      case "graph.patch":
        graphFor(message.rootId)?.applyPatch(message);
        return;
      case "projects.needsYou":
        // The project switcher (lf-projects-web) consumes this; nothing subscribes yet.
        return;
      default: {
        const exhaustive: never = message;
        return exhaustive;
      }
    }
  });

  socket.addEventListener("close", (event: CloseEvent) => {
    const { status } = state.getState();
    if (status === "closed") return;
    if (event.code === WS_CLOSE.unauthorized || event.code === WS_CLOSE.forbiddenOrigin) {
      state.setState({ status: "auth-lost", error: undefined });
      options.onAuthLost();
    } else if (event.code === WS_CLOSE.messageTooBig) {
      state.setState({
        status: "failed",
        error:
          "Live updates stopped: the server refused a message as too big (1009). Reload the page.",
      });
    } else {
      state.setState({ status: "reconnecting" });
    }
  });

  function thread(id: string): ThreadSync {
    let sync = known.get(id);
    if (sync === undefined) {
      sync = createThreadSync(id);
      known.set(id, sync);
    }
    return sync;
  }

  function retain(sync: ThreadSync): () => void {
    known.set(sync.id, sync);
    const refs = (retained.get(sync.id) ?? 0) + 1;
    retained.set(sync.id, refs);
    if (refs === 1) subscribe(sync);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (retained.get(sync.id) ?? 1) - 1;
      if (left > 0) {
        retained.set(sync.id, left);
        return;
      }
      retained.delete(sync.id);
      known.delete(sync.id);
      send({ type: "unsubscribe", subscription: { topic: "thread", id: sync.id } });
    };
  }

  function graph(rootId: string | undefined): GraphSync {
    const key = graphKey(rootId);
    let sync = knownGraphs.get(key);
    if (sync === undefined) {
      sync = createGraphSync(rootId);
      knownGraphs.set(key, sync);
    }
    return sync;
  }

  function retainGraph(sync: GraphSync): () => void {
    knownGraphs.set(sync.key, sync);
    const refs = (retainedGraphs.get(sync.key) ?? 0) + 1;
    retainedGraphs.set(sync.key, refs);
    if (refs === 1) send({ type: "subscribe", subscription: graphTopic(sync) });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (retainedGraphs.get(sync.key) ?? 1) - 1;
      if (left > 0) {
        retainedGraphs.set(sync.key, left);
        return;
      }
      retainedGraphs.delete(sync.key);
      knownGraphs.delete(sync.key);
      send({ type: "unsubscribe", subscription: graphTopic(sync) });
    };
  }

  return {
    state,
    thread,
    retain,
    subscribeThread(id) {
      const sync = thread(id);
      return { thread: sync, release: retain(sync) };
    },
    graph,
    retainGraph,
    subscribeGraph(rootId) {
      const sync = graph(rootId);
      return { graph: sync, release: retainGraph(sync) };
    },
    connect() {
      state.setState({ status: "connecting", error: undefined });
      socket.reconnect();
    },
    close() {
      state.setState({ status: "closed" });
      socket.close();
    },
  };
}
