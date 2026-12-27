import {
  ServerMessageSchema,
  WS_CLOSE,
  type ClientMessage,
  type GraphTopic,
  type ProjectsNeedsYouMessage,
  type ServerMessage,
  type TasksPatchMessage,
} from "@pi-canopy/shared/sync/sync";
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
  /**
   * A `projects.needsYou` frame (FR-P5): every project's count; a project not listed has 0. When
   * set, the client subscribes the `projects` topic on every open.
   */
  readonly onProjectsNeedsYou?: (projects: ProjectsNeedsYouMessage["projects"]) => void;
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
  /**
   * Load a thread that is about to be opened, and keep it like a visited one. Resolves once it is
   * loaded or failed; at once if it is in memory.
   */
  warm(id: string): Promise<void>;
  /** `thread` plus `retain`. */
  subscribeThread(id: string): ThreadSubscription;
  /**
   * The store for a graph topic, created on first use. Undefined `rootId` is every root of
   * `projectId`, or of every project when that is undefined too; a one-root topic ignores it.
   */
  graph(rootId: string | undefined, projectId?: string): GraphSync;
  /** Subscribe `graph`'s topic (ref-counted per topic); returns its release. */
  retainGraph(graph: GraphSync): () => void;
  /** `graph` plus `retainGraph`. */
  subscribeGraph(rootId: string | undefined, projectId?: string): GraphSubscription;
  /**
   * Subscribe a project's `tasks` topic (tracker spec FR-R11; ref-counted per project) and call
   * `onPatch` with each `tasks.patch`. The first patch after every open is a `reset`. Returns the
   * release; the last one unsubscribes.
   */
  subscribeTasks(projectId: string, onPatch: (patch: TasksPatchMessage) => void): () => void;
  /** Open the socket (it starts closed). Again after `close()`, reconnects. */
  connect(): void;
  close(): void;
};

/** The messages addressed to one thread topic. */
type ThreadContractMessage = Extract<ServerMessage, { type: `thread.${string}`; id: string }>;

function applyThreadMessage(sync: ThreadSync, message: ThreadContractMessage): void {
  switch (message.type) {
    case "thread.snapshot":
      return sync.applySnapshot(message);
    case "thread.rows":
      return sync.applyRows(message);
    case "thread.stream":
      return sync.applyStream(message);
    case "thread.toolOutput":
      return sync.applyToolOutput(message);
    case "thread.header":
      return sync.applyHeader(message);
    case "thread.composer":
      return sync.applyComposer(message);
    case "thread.cards":
      return sync.applyCards(message);
    case "thread.forks":
      return sync.applyForks(message.groups);
    case "thread.plans":
      return sync.applyPlans(message.plans);
    case "thread.needsYou":
      return sync.applyNeedsYou(message.view);
    default: {
      const exhaustive: never = message;
      return exhaustive;
    }
  }
}

/**
 * Threads kept in memory after their last release, so going back to one draws it at once. The
 * snapshot that answers the new subscribe then replaces whatever changed meanwhile.
 */
export const KEPT_THREADS = 12;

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
  /** Thread stores by id: the subscribed ones and the last {@link KEPT_THREADS} released. */
  const known = new Map<string, ThreadSync>();
  /** Subscribed thread ids and their reference counts. */
  const retained = new Map<string, number>();
  /** Graph stores by `graphKey`, and the subscribed keys' reference counts. */
  const knownGraphs = new Map<string, GraphSync>();
  const retainedGraphs = new Map<string, number>();
  /** `tasks` topic listeners by project id; a project is subscribed while it has one. */
  const taskListeners = new Map<string, Set<(patch: TasksPatchMessage) => void>>();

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
      subscription: {
        topic: "thread",
        id: sync.id,
        ...(from === undefined ? {} : { fromKey: from }),
      },
    });
  }

  function graphTopic(graph: GraphSync): GraphTopic {
    if (graph.rootId !== undefined) return { topic: "graph", rootId: graph.rootId };
    return graph.projectId === undefined
      ? { topic: "graph" }
      : { topic: "graph", projectId: graph.projectId };
  }

  function retainedGraph(key: string): GraphSync | undefined {
    return retainedGraphs.has(key) ? knownGraphs.get(key) : undefined;
  }

  /**
   * The subscribed graphs a `tree.patch`, `trees.patch` or `next.rows` is for. One with a `rootId` is that root's.
   * One without is an all-roots graph's, but it does not name the project: every all-roots graph
   * takes it. The app holds one at a time (the active project's); a switch releases the old one
   * before subscribing the new, so the old topic's last frames land before the new `reset`.
   */
  function graphsFor(rootId: string | undefined): GraphSync[] {
    if (rootId !== undefined) {
      const graph = retainedGraph(graphKey(rootId));
      return graph === undefined ? [] : [graph];
    }
    const all: GraphSync[] = [];
    for (const key of retainedGraphs.keys()) {
      const graph = knownGraphs.get(key);
      if (graph !== undefined && graph.rootId === undefined) all.push(graph);
    }
    return all;
  }

  socket.addEventListener("open", () => {
    state.setState({ status: "open", error: undefined });
    // One per client (FR-P5): the switcher's counts. The server answers with the current counts.
    if (options.onProjectsNeedsYou !== undefined) {
      send({ type: "subscribe", subscription: { topic: "projects" } });
    }
    for (const id of retained.keys()) {
      const sync = known.get(id);
      if (sync !== undefined) subscribe(sync);
    }
    // The server answers each with a `reset: true` patch, so nothing missed needs replaying.
    for (const key of retainedGraphs.keys()) {
      const graph = knownGraphs.get(key);
      if (graph !== undefined) send({ type: "subscribe", subscription: graphTopic(graph) });
    }
    for (const projectId of taskListeners.keys()) {
      send({ type: "subscribe", subscription: { topic: "tasks", projectId } });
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
      case "thread.snapshot":
      case "thread.rows":
      case "thread.stream":
      case "thread.toolOutput":
      case "thread.header":
      case "thread.composer":
      case "thread.cards":
      case "thread.forks":
      case "thread.plans":
      case "thread.needsYou": {
        const sync = threadFor(message.id);
        if (sync !== undefined) applyThreadMessage(sync, message);
        return;
      }
      case "next.rows":
        for (const graph of graphsFor(message.rootId)) graph.applyNextRows(message.rows);
        return;
      case "error":
        if (message.subscription?.topic === "thread") {
          threadFor(message.subscription.id)?.fail(message.message);
        } else if (message.subscription?.topic === "graph") {
          const { rootId, projectId } = message.subscription;
          retainedGraph(graphKey(rootId, projectId))?.fail(message.message);
        }
        return;
      case "tree.patch":
        for (const graph of graphsFor(message.rootId)) graph.applyPatch(message);
        return;
      case "trees.patch":
        // The tree list is not scoped to a root: every all-roots graph takes it.
        for (const graph of graphsFor(undefined)) graph.applyTrees(message);
        return;
      case "projects.needsYou":
        options.onProjectsNeedsYou?.(message.projects);
        return;
      case "tasks.patch":
        for (const listener of taskListeners.get(message.projectId) ?? []) listener(message);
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

  /** Keep a released store as the newest, and forget the oldest past the limit. */
  function keepReleased(sync: ThreadSync): void {
    known.delete(sync.id);
    const { loaded, error } = sync.store.getState();
    // An unloaded or failed one has nothing worth showing: the next visit starts clean.
    if (!loaded || error !== undefined) return;
    known.set(sync.id, sync);
    const released = [...known.keys()].filter((id) => !retained.has(id));
    for (const id of released.slice(0, -KEPT_THREADS)) known.delete(id);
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
      keepReleased(sync);
      send({ type: "unsubscribe", subscription: { topic: "thread", id: sync.id } });
    };
  }

  function warm(id: string): Promise<void> {
    const sync = thread(id);
    const isSettled = () => {
      const { loaded, error } = sync.store.getState();
      return loaded || error !== undefined;
    };
    if (isSettled()) return Promise.resolve();
    const release = retain(sync);
    return new Promise((resolve) => {
      const stop = sync.store.subscribe(() => {
        if (!isSettled()) return;
        stop();
        release();
        resolve();
      });
    });
  }

  function graph(rootId: string | undefined, projectId?: string): GraphSync {
    const key = graphKey(rootId, projectId);
    let sync = knownGraphs.get(key);
    if (sync === undefined) {
      sync = createGraphSync(rootId, projectId);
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

  function subscribeTasks(
    projectId: string,
    onPatch: (patch: TasksPatchMessage) => void,
  ): () => void {
    // A fresh function per call, so two subscribers passing the same callback count twice.
    const listener = (patch: TasksPatchMessage) => onPatch(patch);
    let listeners = taskListeners.get(projectId);
    if (listeners === undefined) {
      listeners = new Set();
      taskListeners.set(projectId, listeners);
      send({ type: "subscribe", subscription: { topic: "tasks", projectId } });
    }
    listeners.add(listener);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = taskListeners.get(projectId);
      left?.delete(listener);
      if (left === undefined || left.size > 0) return;
      taskListeners.delete(projectId);
      send({ type: "unsubscribe", subscription: { topic: "tasks", projectId } });
    };
  }

  return {
    state,
    thread,
    retain,
    warm,
    subscribeTasks,
    subscribeThread(id) {
      const sync = thread(id);
      return { thread: sync, release: retain(sync) };
    },
    graph,
    retainGraph,
    subscribeGraph(rootId, projectId) {
      const sync = graph(rootId, projectId);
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
