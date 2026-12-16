/**
 * WebSocket sync on `/ws` (spec §5.5, FR-27..FR-29, AC-8, AC-9). `ws` in `noServer` mode on the
 * HTTP server's `upgrade` event (`.pi/plans/libraries.md`):
 *
 * - Upgrade: Host, then `Origin`, then the session (`upgrade.ts`). A refusal is a plain HTTP 401,
 *   403 or 404 response on the upgrade; no socket opens.
 * - Frames: JSON text validated with `ClientMessageSchema`. A bad frame gets a `bad_message` error
 *   and the socket stays open. A frame over `maxPayloadBytes` closes it with `WS_CLOSE.messageTooBig`
 *   (`ws` does it).
 * - HTTP: `GET /threads/:id/entries` pages a thread's older entries for the client's transcript
 *   (`thread-entries.ts`), the history the `thread` topic's window no longer holds.
 * - Topics: `thread` relays the Durable conversation view watch (`thread-topic.ts`), and sends
 *   `thread.forks` (the thread's fork group views, `forkGroupViews`) right after the first
 *   `thread.value`, then after any projection change that alters them (each flush recomputes every
 *   thread sub and sends only a list whose JSON differs from the last one sent, so a `remove`
 *   change, which no longer knows its parent, cannot be missed). `thread.plans` (W12) follows the
 *   same rule, flushed on projection changes and on plan store changes; `graph` sends `graph.patch` built
 *   from projection changes (`graph.ts`). Both are coalesced per event-loop turn.
 * - Backpressure: after every send, a socket whose unwritten bytes passed `maxBufferedBytes` is
 *   closed with `WS_CLOSE.slowConsumer`; the client reconnects and resumes with `from`. Unwritten
 *   bytes are counted from `send` until its write callback, so the frame just sent always counts.
 * - Heartbeat: a ping every `heartbeatMs`; a peer that missed the last pong is terminated. The
 *   session is checked again on each beat; a revoked or expired one closes the socket with
 *   `WS_CLOSE.unauthorized`.
 * - Shutdown (`close`): every watch stops and every socket closes with `WS_CLOSE.goingAway`;
 *   sockets still open after `closeGraceMs` are terminated.
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { diffRevisions } from "@earendil-works/chord/delta";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ConversationWatch, Harness } from "@earendil-works/pi-durable";
import {
  ClientMessageSchema,
  type GraphTopic,
  type ProjectsTopic,
  type ServerErrorMessage,
  type ServerMessage,
  type SyncTopic,
  type TasksTopic,
  type ThreadTopic,
  WS_CLOSE,
} from "@pi-canopy/shared/sync/messages";
import type { Logger } from "pino";
import { type RawData, type WebSocket, WebSocketServer } from "ws";
import type { ServerFeature } from "@/app/feature";
import type { CanopyAuth } from "@/features/auth/create-auth";
import { getSessionFromRequest } from "@/features/auth/session";
import type { PlanStore } from "@/features/plans/plan-store";
import { planViews } from "@/features/plans/plan-views";
import { forkGroupViews } from "@/features/threads/forks/fork-views";
import type { ThreadProjection } from "@/features/threads/views/projection";
import type { ThreadsFeature } from "@/features/threads/feature";
import type { ListScope } from "@/features/threads/views/views";
import type { NextFeature, NextSource } from "@/features/next/feature";
import type { TerminalFeature } from "@/features/terminal/feature";
import { openTerminalRelay } from "@/features/terminal/terminal-topic";
import { isPiThreadId } from "@/features/pi-trees/ids";
import type { PiTreesFeature } from "@/features/pi-trees/feature";
import { openPiNodeRelay } from "@/features/pi-trees/views/pi-thread-view";
import { tabIdOfThread, type TerminalTabId } from "@pi-canopy/shared/terminal/terminal-api";
import {
  type BackgroundMemberRef,
  memberOfThread,
} from "@pi-canopy/shared/background-runs/background-run";
import type { EngineFeature } from "@/features/engine/feature";
import { openMemberRelay } from "@/features/engine/background/member-relay";
import type { ProjectsFeature } from "@/features/projects/feature";
import type { TaskStore } from "@/features/tasks/task-store";
import type { NextRow } from "@pi-canopy/shared/api/views";
import { buildGraph, diffGraph, EMPTY_GRAPH, type Graph, scopeGraph } from "./graph";
import { registerThreadEntriesRoute } from "./thread-entries";
import { openThreadRelay, windowFrom } from "./thread-topic";
import { decideUpgrade, headersOf, type UpgradeDecision } from "./upgrade";

/** Client frames are subscribe/unsubscribe only; 16 KiB is far above any valid one. */
export const DEFAULT_MAX_PAYLOAD_BYTES = 16 * 1024;
/** A client this far behind is dropped rather than buffered without bound. */
export const DEFAULT_MAX_BUFFERED_BYTES = 16 * 1024 * 1024;
export const DEFAULT_HEARTBEAT_MS = 30_000;
export const DEFAULT_CLOSE_GRACE_MS = 1_000;

export type SyncFeatureOptions = {
  readonly threads: Pick<ThreadsFeature, "projection" | "plans">;
  /** When set, graph subscriptions also get `next.rows` (W11.2). */
  readonly next?: Pick<NextFeature, "source">;
  /** When set, the `projects` topic sends the FR-P5 needs-you counts; else it is `unknown_topic`. */
  readonly projects?: Pick<ProjectsFeature, "service" | "needsYou">;
  /** When set, the `tasks` topic sends `tasks.patch` (tracker FR-R11); else it is `unknown_topic`. */
  readonly tasks?: { readonly store: () => TaskStore };
  /** When set, a `thread` topic with a `terminal:<tabId>` id streams that Terminal tab. */
  readonly terminal?: Pick<TerminalFeature, "tabs">;
  /** When set, pi trees join the graph and a `thread` topic with a `pt_` id streams that node. */
  readonly piTrees?: Pick<PiTreesFeature, "views" | "graph" | "projectOf" | "subscribe">;
  /** When set, a `thread` topic with a `bgrun:` id streams that background run member. */
  readonly background?: Pick<EngineFeature, "background">;
  readonly maxPayloadBytes?: number;
  readonly maxBufferedBytes?: number;
  readonly heartbeatMs?: number;
  readonly closeGraceMs?: number;
  /** FR-14 short model name for a model id. Default: the id unchanged. */
  readonly shortName?: (modelId: string) => string;
};

export type SyncFeature = ServerFeature & {
  /** Open sockets; for tests and diagnostics. */
  clientCount(): number;
};

type ThreadSub = {
  readonly kind: "thread";
  readonly topic: ThreadTopic;
  /** Set once the watch is open; a sub removed before that stops the watch when it arrives. */
  handle: ConversationWatch | undefined;
  removed: boolean;
  /** The JSON of the last `thread.forks` groups sent; undefined until the first one. */
  forksSent: string | undefined;
  /** The JSON of the last `thread.plans` list sent; undefined until the first one. */
  plansSent: string | undefined;
};

type GraphSub = {
  readonly kind: "graph";
  readonly topic: GraphTopic;
  /** What this client was last sent; the next patch is the diff from it. */
  sent: Graph | undefined;
  /** The JSON of the last `next.rows` sent, and the number of the newest rows read started. */
  nextSent: string | undefined;
  nextSeq: number;
};

type ProjectsSub = {
  readonly kind: "projects";
  readonly topic: ProjectsTopic;
  /** The JSON of the last `projects.needsYou` list sent; undefined until the first one. */
  sent: string | undefined;
};

type TasksSub = {
  readonly kind: "tasks";
  readonly topic: TasksTopic;
  /** The JSON of each row last sent, by task id; undefined until the reset. */
  sent: Map<string, string> | undefined;
};

type RelaySink = {
  value(value: JsonValue): void;
  ops(ops: ReturnType<typeof diffRevisions>): void;
  retired(): void;
};

type OpenRelay = (sink: RelaySink) => Promise<{ stop(): void } | undefined>;

/** A `thread` topic served by a relay of our own: a Terminal tab or a pi node. */
type RelaySub = {
  readonly kind: "relay";
  readonly topic: ThreadTopic;
  /** Set once the relay is open; a sub removed before that stops the relay when it arrives. */
  relay: { stop(): void } | undefined;
  removed: boolean;
};

type Sub = ThreadSub | GraphSub | ProjectsSub | TasksSub | RelaySub;

type Client = {
  readonly ws: WebSocket;
  /** The upgrade request's headers (cookie or bearer), to check the session again on each beat. */
  readonly headers: Headers;
  readonly subs: Map<string, Sub>;
  alive: boolean;
  /** Bytes handed to `ws.send` whose write callback has not run yet. */
  unwritten: number;
  /** A session check is in flight; the next beat skips it. */
  checking: boolean;
  /** Frames are handled one at a time, in order. */
  queue: Promise<void>;
};

function subKey(topic: SyncTopic): string {
  switch (topic.topic) {
    case "thread":
      return `thread:${topic.id}`;
    case "graph":
      return graphScopeKey(topic);
    case "projects":
      return "projects";
    case "tasks":
      return `tasks:${topic.projectId}`;
    default: {
      const exhaustive: never = topic;
      return exhaustive;
    }
  }
}

/** The next-rows scope of a graph topic. */
function graphScope({ rootId, projectId }: GraphTopic): ListScope {
  return { rootId, projectId };
}

/** One key per graph scope: the root, the project, or both (`*` when absent). */
function graphScopeKey(topic: GraphTopic): string {
  return `graph:${topic.rootId ?? "*"}:${topic.projectId ?? "*"}`;
}

function refuseUpgrade(socket: Duplex, decision: Extract<UpgradeDecision, { kind: "refuse" }>) {
  const body = decision.reason;
  socket.end(
    `HTTP/1.1 ${decision.status} ${body}\r\n` +
      "Connection: close\r\n" +
      "Content-Type: text/plain; charset=utf-8\r\n" +
      `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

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

export function createSyncFeature(options: SyncFeatureOptions): SyncFeature {
  const maxPayload = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  const maxBuffered = options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const closeGraceMs = options.closeGraceMs ?? DEFAULT_CLOSE_GRACE_MS;
  const shortName = options.shortName ?? ((id: string) => id);

  const clients = new Set<Client>();
  let closing = false;
  let stop: (() => Promise<void>) | undefined;

  return {
    name: "sync",
    clientCount: () => clients.size,

    routes({ api, harness }) {
      registerThreadEntriesRoute({
        api,
        harness,
        projection: () => options.threads.projection(),
        context: BACKGROUND_CONTEXT,
      });
    },

    listening({ server, harness, auth, network, modelConfig, log }) {
      const projection = options.threads.projection();
      const plans = options.threads.plans();
      const allowedHosts = new Set(network.allowedHosts);
      const trustedOrigins = new Set(network.trustedOrigins);
      const defaultModelId = modelConfig.defaultModel?.id;
      const graphOptions = {
        modelShortName: (model: { readonly modelId: string } | undefined) => {
          const id = model?.modelId ?? defaultModelId;
          return id === undefined ? null : shortName(id);
        },
      };
      const wss = new WebSocketServer({ noServer: true, maxPayload });
      const pendingCookies = new WeakMap<IncomingMessage, readonly string[]>();
      wss.on("headers", (headers, req) => {
        for (const cookie of pendingCookies.get(req) ?? []) headers.push(`Set-Cookie: ${cookie}`);
      });

      const next = options.next?.source();
      const projects = options.projects;
      const tasks = options.tasks?.store();
      const hub = createHub({
        projection,
        next,
        projects,
        tasks,
        plans,
        terminal: options.terminal,
        piTrees: options.piTrees,
        background: options.background,
        harness,
        auth,
        log,
        maxBuffered,
        graphOptions,
        clients,
      });

      const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        socket.on("error", (err) => log.debug({ err }, "upgrade socket error"));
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
        wss.handleUpgrade(req, socket, head, (ws) => hub.accept(ws, headers));
      }

      server.on("upgrade", onUpgrade);
      const unsubscribeProjection = projection.subscribe(() => {
        hub.graphChanged();
        hub.threadSubsChanged();
        hub.projectsChanged();
      });
      const unsubscribePlans = plans.subscribe(() => hub.threadSubsChanged());
      const unsubscribeNext = next?.subscribe(() => hub.nextChanged());
      const unsubscribeProjects = projects?.service().subscribe(() => hub.projectsChanged());
      const unsubscribeTasks = tasks?.subscribe((projectId) => hub.tasksChanged(projectId));
      const unsubscribePiTrees = options.piTrees?.subscribe(() => hub.graphChanged());
      const unsubscribe = () => {
        unsubscribeProjection();
        unsubscribePlans();
        unsubscribeNext?.();
        unsubscribeProjects?.();
        unsubscribeTasks?.();
        unsubscribePiTrees?.();
      };
      const heartbeat = setInterval(() => hub.heartbeat(), heartbeatMs);
      heartbeat.unref();

      stop = async () => {
        closing = true;
        server.off("upgrade", onUpgrade);
        clearInterval(heartbeat);
        unsubscribe();
        await hub.closeAll(closeGraceMs);
        await new Promise<void>((resolve) => wss.close(() => resolve()));
      };
    },

    async close() {
      closing = true;
      await stop?.();
    },
  };
}

function createHub({
  projection,
  next,
  projects,
  tasks,
  plans,
  terminal,
  piTrees,
  background,
  harness,
  auth,
  log,
  maxBuffered,
  graphOptions,
  clients,
}: {
  projection: ThreadProjection;
  next: NextSource | undefined;
  projects: SyncFeatureOptions["projects"];
  tasks: TaskStore | undefined;
  plans: PlanStore;
  terminal: SyncFeatureOptions["terminal"];
  piTrees: SyncFeatureOptions["piTrees"];
  background: SyncFeatureOptions["background"];
  harness: Harness;
  auth: CanopyAuth;
  log: Logger;
  maxBuffered: number;
  graphOptions: Parameters<typeof buildGraph>[1];
  clients: Set<Client>;
}) {
  const context = BACKGROUND_CONTEXT;
  let graphFlush: NodeJS.Immediate | undefined;
  let forksFlush: NodeJS.Immediate | undefined;
  let nextFlush: NodeJS.Immediate | undefined;
  let projectsFlush: NodeJS.Immediate | undefined;
  let tasksFlush: NodeJS.Immediate | undefined;
  /** Projects whose tasks changed since the last tasks flush. */
  const tasksPending = new Set<string>();
  /** Bumped on every rows change, so a subscribe can tell its first read went stale. */
  let nextVersion = 0;

  function send(client: Client, message: ServerMessage): void {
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

  /** Close the client with `unauthorized` if its session was revoked or expired. */
  async function checkSession(client: Client): Promise<void> {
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

  function stopSub(sub: Sub): void {
    if (sub.kind === "relay") {
      sub.removed = true;
      sub.relay?.stop();
      return;
    }
    if (sub.kind !== "thread") return;
    sub.removed = true;
    void sub.handle?.stop();
  }

  /**
   * Serves a `thread` topic from one of our relays. `open` returns undefined for an id that does
   * not exist; `missing` and `gone` word the `not_found` errors.
   */
  async function subscribeRelay(
    client: Client,
    topic: ThreadTopic,
    { open, missing, gone }: { open: OpenRelay | undefined; missing: string; gone: string },
  ): Promise<void> {
    const key = subKey(topic);
    const old = client.subs.get(key);
    if (old !== undefined) stopSub(old);
    if (open === undefined) {
      client.subs.delete(key);
      send(client, errorMessage("unknown_topic", `${missing}: not available`, topic));
      return;
    }
    const sub: RelaySub = { kind: "relay", topic, relay: undefined, removed: false };
    client.subs.set(key, sub);
    const relay = await open({
      value: (value) => {
        if (!sub.removed) send(client, { type: "thread.value", id: topic.id, value });
      },
      ops: (ops) => {
        if (!sub.removed) send(client, { type: "thread.ops", id: topic.id, ops });
      },
      retired: () => {
        stopSub(sub);
        if (client.subs.get(key) === sub) client.subs.delete(key);
        send(client, errorMessage("not_found", gone, topic));
      },
    }).catch((err: unknown) => {
      if (client.subs.get(key) === sub) client.subs.delete(key);
      throw err;
    });
    if (relay === undefined) {
      if (client.subs.get(key) === sub) client.subs.delete(key);
      send(client, errorMessage("not_found", missing, topic));
      return;
    }
    sub.relay = relay;
    if (sub.removed) relay.stop();
  }

  function subscribeTerminal(client: Client, topic: ThreadTopic, tabId: TerminalTabId) {
    const tabs = terminal?.tabs();
    return subscribeRelay(client, topic, {
      open: tabs === undefined ? undefined : (sink) => openTerminalRelay({ tabs, tabId, sink }),
      missing: `no terminal tab ${tabId}`,
      gone: `terminal tab ${tabId} closed`,
    });
  }

  function subscribePiNode(client: Client, topic: ThreadTopic) {
    const views = piTrees?.views();
    return subscribeRelay(client, topic, {
      open:
        views === undefined
          ? undefined
          : (sink) => openPiNodeRelay({ views, nodeId: topic.id, sink }),
      missing: `no pi node ${topic.id}`,
      gone: `pi node ${topic.id} closed`,
    });
  }

  function subscribeMember(client: Client, topic: ThreadTopic, ref: BackgroundMemberRef) {
    const runs = background?.background();
    return subscribeRelay(client, topic, {
      open:
        runs === undefined ? undefined : (sink) => openMemberRelay({ background: runs, ref, sink }),
      missing: `no background run member ${ref.runId}/${ref.key}`,
      gone: `background run ${ref.runId} gone`,
    });
  }

  /** The Durable graph with the pi trees'. */
  function fullGraph(): Graph {
    const durable = buildGraph(projection, graphOptions);
    const pi = piTrees?.graph();
    if (pi === undefined || pi.nodes.size === 0) return durable;
    return {
      nodes: new Map([...durable.nodes, ...pi.nodes]),
      edges: new Map([...durable.edges, ...pi.edges]),
    };
  }

  function detach(client: Client): void {
    if (!clients.delete(client)) return;
    for (const sub of client.subs.values()) stopSub(sub);
    client.subs.clear();
  }

  /** Stop the client's watches now and close its socket; force it shut if it does not finish. */
  function drop(client: Client, code: number, reason: string): void {
    detach(client);
    client.ws.close(code, reason);
    const timer = setTimeout(() => client.ws.terminate(), DEFAULT_CLOSE_GRACE_MS);
    timer.unref();
    client.ws.once("close", () => clearTimeout(timer));
  }

  async function subscribeThread(client: Client, topic: ThreadTopic): Promise<void> {
    const key = subKey(topic);
    const old = client.subs.get(key);
    if (old !== undefined) stopSub(old);
    const window = windowFrom(topic.from);
    if (window === undefined) {
      send(client, errorMessage("bad_message", "from is not an entry id", topic));
      client.subs.delete(key);
      return;
    }
    await Promise.all([projection.ready(), plans.ready()]);
    const thread = projection.thread(topic.id);
    if (thread === undefined || thread.doc.deletedAt !== undefined) {
      send(client, errorMessage("not_found", `no thread ${topic.id}`, topic));
      client.subs.delete(key);
      return;
    }
    const sub: ThreadSub = {
      kind: "thread",
      topic,
      handle: undefined,
      removed: false,
      forksSent: undefined,
      plansSent: undefined,
    };
    client.subs.set(key, sub);
    const handle = await openThreadRelay({
      harness,
      conversationId: thread.conversationId,
      window,
      context,
      sink: {
        value: (value) => {
          if (sub.removed) return;
          send(client, { type: "thread.value", id: topic.id, value });
          sendForks(client, sub);
          sendPlans(client, sub);
        },
        ops: (ops) => {
          if (!sub.removed) send(client, { type: "thread.ops", id: topic.id, ops });
        },
        failed: (err) => {
          log.warn({ err, threadId: topic.id }, "thread watch failed");
          if (!sub.removed) send(client, errorMessage("internal", "thread watch failed", topic));
        },
        retired: () => {
          stopSub(sub);
          if (client.subs.get(key) === sub) client.subs.delete(key);
          send(client, errorMessage("not_found", `thread ${topic.id} is gone`, topic));
        },
      },
    });
    if (handle === undefined) {
      if (client.subs.get(key) === sub) client.subs.delete(key);
      send(client, errorMessage("not_found", `no conversation for thread ${topic.id}`, topic));
      return;
    }
    sub.handle = handle;
    if (sub.removed) void handle.stop();
  }

  /** Send the sub's `thread.forks` if it differs from the last one sent (always, the first time). */
  function sendForks(client: Client, sub: ThreadSub): void {
    const groups = forkGroupViews(projection, sub.topic.id);
    const json = JSON.stringify(groups);
    if (json === sub.forksSent) return;
    sub.forksSent = json;
    send(client, { type: "thread.forks", id: sub.topic.id, groups });
  }

  /** Send the sub's `thread.plans` if it differs from the last one sent (always, the first time). */
  function sendPlans(client: Client, sub: ThreadSub): void {
    const list = planViews(projection, plans.list(sub.topic.id));
    const json = JSON.stringify(list);
    if (json === sub.plansSent) return;
    sub.plansSent = json;
    send(client, { type: "thread.plans", id: sub.topic.id, plans: list });
  }

  async function subscribeGraph(client: Client, topic: GraphTopic): Promise<void> {
    await projection.ready();
    const key = subKey(topic);
    const sub: GraphSub = {
      kind: "graph",
      topic,
      sent: undefined,
      nextSent: undefined,
      nextSeq: 0,
    };
    // Read the rows first so `next.rows` goes out right after the reset patch, in the same turn.
    const seq = ++sub.nextSeq;
    const version = nextVersion;
    const rows = await next?.rows(graphScope(topic));
    client.subs.set(key, sub);
    flushGraphSub(client, sub, fullGraph());
    if (rows !== undefined) sendNextRows(client, sub, seq, rows);
    // The rows changed while they were read, before this sub could hear about it: read again.
    if (nextVersion !== version) nextChanged();
  }

  /** Re-reads the rows for every graph sub on the next turn (one read per scope). */
  function nextChanged(): void {
    nextVersion += 1;
    if (next === undefined || nextFlush !== undefined) return;
    nextFlush = setImmediate(() => {
      nextFlush = undefined;
      const reads = new Map<string, Promise<NextRow[]>>();
      for (const client of clients) {
        for (const sub of client.subs.values()) {
          if (sub.kind !== "graph" || sub.sent === undefined) continue;
          const scope = graphScopeKey(sub.topic);
          let read = reads.get(scope);
          if (read === undefined) {
            read = next.rows(graphScope(sub.topic));
            reads.set(scope, read);
          }
          const seq = ++sub.nextSeq;
          read.then(
            (rows) => sendNextRows(client, sub, seq, rows),
            (err: unknown) => log.error({ err, topic: sub.topic }, "next rows failed"),
          );
        }
      }
    });
  }

  /** Sends `rows` unless a newer read started since `seq` or they equal what was last sent. */
  function sendNextRows(client: Client, sub: GraphSub, seq: number, rows: NextRow[]): void {
    if (seq !== sub.nextSeq) return;
    const json = JSON.stringify(rows);
    if (json === sub.nextSent) return;
    sub.nextSent = json;
    const { rootId } = sub.topic;
    send(client, { type: "next.rows", ...(rootId === undefined ? {} : { rootId }), rows });
  }

  function flushGraphSub(client: Client, sub: GraphSub, graph: Graph): void {
    const { projectId } = sub.topic;
    const after = scopeGraph(
      graph,
      sub.topic.rootId,
      projectId === undefined
        ? undefined
        : (rootId) =>
            (projection.thread(rootId)?.doc.projectId ?? piTrees?.projectOf(rootId)) === projectId,
    );
    const patch = diffGraph({
      before: sub.sent ?? EMPTY_GRAPH,
      after,
      rootId: sub.topic.rootId,
      reset: sub.sent === undefined,
    });
    sub.sent = after;
    if (patch !== undefined) send(client, patch);
  }

  async function subscribeProjects(client: Client, topic: ProjectsTopic): Promise<void> {
    if (projects === undefined) {
      send(client, errorMessage("unknown_topic", "this server has no projects", topic));
      return;
    }
    await Promise.all([projection.ready(), projects.service().ready()]);
    const sub: ProjectsSub = { kind: "projects", topic, sent: undefined };
    client.subs.set(subKey(topic), sub);
    sendNeedsYou(client, sub);
  }

  /** Sends the FR-P5 counts unless they equal what this sub was last sent. */
  function sendNeedsYou(client: Client, sub: ProjectsSub): void {
    if (projects === undefined) return;
    const list = projects.needsYou();
    const json = JSON.stringify(list);
    if (json === sub.sent) return;
    sub.sent = json;
    send(client, { type: "projects.needsYou", projects: list });
  }

  async function subscribeTasks(client: Client, topic: TasksTopic): Promise<void> {
    if (tasks === undefined) {
      send(client, errorMessage("unknown_topic", "this server has no tasks", topic));
      return;
    }
    await tasks.ready();
    const sub: TasksSub = { kind: "tasks", topic, sent: undefined };
    client.subs.set(subKey(topic), sub);
    sendTasks(client, sub);
  }

  /**
   * Sends the rows of the sub's project that differ from what it was last sent: every row on the
   * first call (`reset: true`), then changed rows, including rows whose derived `state` or
   * `unblocks` changed because another task did (FR-R11), and the ids of deleted tasks.
   */
  function sendTasks(client: Client, sub: TasksSub): void {
    if (tasks === undefined) return;
    const rows = tasks.rows(sub.topic.projectId);
    const reset = sub.sent === undefined;
    const before = sub.sent ?? new Map<string, string>();
    const sent = new Map(rows.map((row) => [row.id, JSON.stringify(row)]));
    const upsert = rows.filter((row) => before.get(row.id) !== sent.get(row.id));
    const removeIds = [...before.keys()].filter((id) => !sent.has(id));
    sub.sent = sent;
    if (!reset && upsert.length === 0 && removeIds.length === 0) return;
    send(client, {
      type: "tasks.patch",
      projectId: sub.topic.projectId,
      reset,
      upsert,
      removeIds,
    });
  }

  async function handleFrame(client: Client, text: string): Promise<void> {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      send(client, errorMessage("bad_message", "frame is not JSON"));
      return;
    }
    const parsed = ClientMessageSchema.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where =
        issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
      send(client, errorMessage("bad_message", `${where}${issue?.message ?? "invalid message"}`));
      return;
    }
    const { subscription } = parsed.data;
    if (parsed.data.type === "unsubscribe") {
      const key = subKey(subscription);
      const sub = client.subs.get(key);
      if (sub !== undefined) stopSub(sub);
      client.subs.delete(key);
      return;
    }
    try {
      const tabId = subscription.topic === "thread" ? tabIdOfThread(subscription.id) : undefined;
      const member = subscription.topic === "thread" ? memberOfThread(subscription.id) : undefined;
      if (subscription.topic === "thread" && member !== undefined) {
        await subscribeMember(client, subscription, member);
      } else if (subscription.topic === "thread" && tabId !== undefined) {
        await subscribeTerminal(client, subscription, tabId);
      } else if (subscription.topic === "thread" && isPiThreadId(subscription.id)) {
        await subscribePiNode(client, subscription);
      } else if (subscription.topic === "thread") await subscribeThread(client, subscription);
      else if (subscription.topic === "graph") await subscribeGraph(client, subscription);
      else if (subscription.topic === "projects") await subscribeProjects(client, subscription);
      else await subscribeTasks(client, subscription);
    } catch (err) {
      log.error({ err, subscription }, "subscribe failed");
      send(client, errorMessage("internal", "subscribe failed", subscription));
    }
  }

  return {
    accept(ws: WebSocket, headers: Headers): void {
      const client: Client = {
        ws,
        headers,
        subs: new Map(),
        alive: true,
        unwritten: 0,
        checking: false,
        queue: Promise.resolve(),
      };
      clients.add(client);
      ws.on("pong", () => {
        client.alive = true;
      });
      ws.on("message", (data, isBinary) => {
        if (!clients.has(client)) return;
        if (isBinary) {
          send(client, errorMessage("bad_message", "binary frames are not accepted"));
          return;
        }
        const text = textOf(data);
        client.queue = client.queue.then(() => handleFrame(client, text));
      });
      ws.on("error", (err) => log.debug({ err }, "WebSocket error"));
      ws.on("close", () => detach(client));
    },

    graphChanged(): void {
      if (graphFlush !== undefined) return;
      graphFlush = setImmediate(() => {
        graphFlush = undefined;
        const subs = [...clients].flatMap((client) =>
          [...client.subs.values()].flatMap((sub) =>
            sub.kind === "graph" && sub.sent !== undefined ? [{ client, sub }] : [],
          ),
        );
        if (subs.length === 0) return;
        const graph = fullGraph();
        for (const { client, sub } of subs) flushGraphSub(client, sub, graph);
      });
    },

    nextChanged,

    /** A status or a project changed: re-send each projects sub's counts that differ. */
    projectsChanged(): void {
      if (projectsFlush !== undefined) return;
      projectsFlush = setImmediate(() => {
        projectsFlush = undefined;
        for (const client of clients) {
          for (const sub of client.subs.values()) {
            if (sub.kind === "projects") sendNeedsYou(client, sub);
          }
        }
      });
    },

    /** Tasks of `projectId` changed: re-send each of its tasks subs the rows that differ. */
    tasksChanged(projectId: string): void {
      tasksPending.add(projectId);
      if (tasksFlush !== undefined) return;
      tasksFlush = setImmediate(() => {
        tasksFlush = undefined;
        const changed = new Set(tasksPending);
        tasksPending.clear();
        for (const client of clients) {
          for (const sub of client.subs.values()) {
            if (sub.kind === "tasks" && changed.has(sub.topic.projectId)) sendTasks(client, sub);
          }
        }
      });
    },

    /** Fork groups or plans may have changed: re-send each thread sub's lists that differ. */
    threadSubsChanged(): void {
      if (forksFlush !== undefined) return;
      forksFlush = setImmediate(() => {
        forksFlush = undefined;
        for (const client of clients) {
          for (const sub of client.subs.values()) {
            // Before its first thread.value a sub has sent nothing; that value sends the first list.
            if (sub.kind !== "thread" || sub.removed || sub.forksSent === undefined) continue;
            sendForks(client, sub);
            sendPlans(client, sub);
          }
        }
      });
    },

    heartbeat(): void {
      for (const client of clients) {
        if (!client.alive) {
          detach(client);
          client.ws.terminate();
          continue;
        }
        client.alive = false;
        client.ws.ping();
        void checkSession(client);
      }
    },

    async closeAll(graceMs: number): Promise<void> {
      if (graphFlush !== undefined) clearImmediate(graphFlush);
      if (nextFlush !== undefined) clearImmediate(nextFlush);
      if (forksFlush !== undefined) clearImmediate(forksFlush);
      if (projectsFlush !== undefined) clearImmediate(projectsFlush);
      if (tasksFlush !== undefined) clearImmediate(tasksFlush);
      const sockets = [...clients].map((client) => client.ws);
      const closed = sockets.map(
        (ws) =>
          new Promise<void>((resolve) => {
            if (ws.readyState === ws.CLOSED) resolve();
            else ws.once("close", () => resolve());
          }),
      );
      // Deleting the current element while iterating a Set is safe.
      for (const client of clients) {
        detach(client);
        client.ws.close(WS_CLOSE.goingAway, "server shutting down");
      }
      const timer = setTimeout(() => {
        for (const ws of sockets) ws.terminate();
      }, graceMs);
      await Promise.all(closed);
      clearTimeout(timer);
    },
  };
}
