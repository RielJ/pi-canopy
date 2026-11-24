import {
  AbortRequestSchema,
  CreateRootRequestSchema,
  CreateRootResponseSchema,
  ListRootsQuerySchema,
  ListRootsResponseSchema,
  ListThreadsQuerySchema,
  ListModelsResponseSchema,
  ListThreadsResponseSchema,
  TrackerQuerySchema,
  TrackerResponseSchema,
  PatchThreadRequestSchema,
  PatchThreadResponseSchema,
  SendMessageRequestSchema,
  StartThreadRequestSchema,
  type ApiError,
  type ListModelsResponse,
  type PatchThreadRequest,
  type SendMessageRequest,
} from "@pi-canopy/shared/api/endpoints";
import type { ChatListItem, NextRow, PlanView, RootSummary } from "@pi-canopy/shared/api/views";
import {
  ClientMessageSchema,
  type GraphPatchMessage,
  type NextRowsMessage,
  type ProjectsNeedsYouMessage,
  type ThreadPlansMessage,
} from "@pi-canopy/shared/sync/messages";
import {
  defaultRunSettingsView,
  type RunSettingsView,
} from "@pi-canopy/shared/threads/run-settings";
import { http, HttpResponse, delay, ws, type AnyHandler } from "msw";
import { z } from "zod";
import { tagHandlers, withTags, type TagAction } from "./tags-mock";
import {
  cancelQueuedBuild,
  enqueueBuild,
  startQueuedBuild,
  waitsInQueue,
  type QueuedSend,
} from "./build-queue-mock";
import { streamFakeReply } from "./fake-reply";
import { interruptMockRun } from "./live-mock";
import { plansHandlers } from "./plans-mock";
import { settingsHandlers } from "./settings-mock";
import {
  MOCK_PROJECT_ID,
  MOCK_ROOT_PROJECTS,
  projectsHandlers,
  projectsMockState,
  type ProjectsMockOptions,
  type ProjectsMockState,
} from "./projects-mock";
import { forkHandlers, forksMessage, type ForkMockState, type MockForkGroup } from "./fork-mock";
import { mockGraphPatch } from "./graph-mock";
import { mockNextRowsMessage, mockTrackerRows } from "./tracker-mock";
import { improveHandlers, type ImproveMockOptions } from "./improve-mock";
import { featureRootsHandlers } from "./feature-roots-mock";
import {
  dependsOnGraphPatch,
  dependsOnRejection,
  lineageHandlers,
  type LineageMockState,
} from "./lineage-mock";

/** Same shape the auth feature reads from better-auth `get-session` and `one-time-token/verify`. */
export interface MockSession {
  session: { id: string; userId: string; expiresAt: string };
  user: { id: string; name: string; email: string };
}

export interface MockApiOptions extends ImproveMockOptions, ProjectsMockOptions {
  /**
   * Root id to project id. A root not listed belongs to {@link MOCK_PROJECT_ID}. Default:
   * {@link MOCK_ROOT_PROJECTS}, which gives `p-ship` the sample `root-docs`.
   */
  rootProjects?: Record<string, string>;
  signedIn?: boolean;
  /** Valid one-time tokens. Each works once. */
  oneTimeTokens?: string[];
  roots?: RootSummary[];
  threads?: ChatListItem[];
  /** Artificial latency in ms, so dev shows loading states. */
  latencyMs?: number;
  /** Wire `thread.value` per thread id, sent on subscribe (see `@/mocks/thread-fixtures`). */
  threadViews?: Record<string, unknown>;
  /** Answer each sent message with a canned reply streamed over `/ws`, one word per `stepMs`. */
  fakeReplies?: { stepMs: number };
  /** Fork groups; each parent's are pushed as `thread.forks` (see `@/mocks/fork-mock`). */
  forkGroups?: MockForkGroup[];
  /** How long the mock splitter takes, in ms. Default 1500, so dev shows "Splitting…". */
  splitMs?: number;
  /** How many of the next splits fail, to show the failed card and Retry. Default 0. */
  splitFailures?: number;
  /** How long a Complete's summary turn takes, in ms. Default 0: Done at once. */
  completeMs?: number;
  /** Done threads' summaries by thread id: fork rows' Summary and what a pull copies. */
  summaries?: Record<string, string>;
  /** `GET /api/models`. Default: {@link MOCK_MODELS}. */
  models?: ListModelsResponse;
  /** A queued build starts this many ms after its send. Default: never (call `startQueuedBuild`). */
  buildQueueMs?: number;
  /** Plan-to-review rows for Next (W11.2); the other groups come from the threads' statuses. */
  nextPlanRows?: NextRow[];
  /** Plan cards by thread id, pushed as `thread.plans` on subscribe and by `pushPlans`. */
  threadPlans?: Record<string, PlanView[]>;
}

/** Two models, the first the default, for the Run settings model picker. */
export const MOCK_MODELS: ListModelsResponse = {
  models: [
    {
      provider: "anthropic",
      id: "claude-opus-4-5",
      name: "Claude Opus 4.5",
      shortName: "opus-4.5",
      contextWindow: 200_000,
      maxTokens: 64_000,
      reasoning: true,
    },
    {
      provider: "google",
      id: "gemini-3-pro",
      name: "Gemini 3 Pro",
      shortName: "gemini-3-pro",
      contextWindow: 1_000_000,
      maxTokens: 64_000,
      reasoning: true,
    },
  ],
  defaultModel: { provider: "anthropic", id: "claude-opus-4-5" },
};

/** One mocked `/ws` connection. */
export interface MockSocket {
  /** Client frames, parsed. */
  received: unknown[];
  /** Thread ids this connection is subscribed to now. */
  subscribed: Set<string>;
  /**
   * Graph topics this connection is subscribed to now: a root id, `"*"` for every root, or
   * `"project:<id>"` for every root of one project (FR-P4).
   */
  graphTopics: Set<string>;
  /** Subscribed to the `projects` topic (FR-P5). */
  projectsTopic: boolean;
  send(message: unknown): void;
  close(code: number, reason?: string): void;
}

export interface MockApi {
  handlers: AnyHandler[];
  /** A worktree is free: the thread's queued build starts (message first, then the status). */
  startQueuedBuild(threadId: string): void;
  state: ForkMockState &
    ProjectsMockState &
    LineageMockState & {
      signedIn: boolean;
      oneTimeTokens: Set<string>;
      roots: RootSummary[];
      threads: ChatListItem[];
      /** Every token posted to the verify endpoint, in order. */
      verifyCalls: string[];
      /** Every `requestId` posted to `POST /api/roots`. */
      createRootRequestIds: string[];
      threadViews: Record<string, unknown>;
      /** Every `/ws` connection, oldest first. */
      sockets: MockSocket[];
      /** Every valid `POST /api/threads/:id/messages`, in order. */
      sentMessages: (SendMessageRequest & { threadId: string })[];
      /** Every valid `POST /api/threads/:id/abort`, in order. */
      aborts: { threadId: string; requestId: string }[];
      /** Every valid `POST /api/threads/:id/start`, in order. */
      starts: { threadId: string; requestId: string }[];
      /** Build sends waiting in the queue, by thread id (see `./build-queue-mock`). */
      queuedBuilds: Map<string, QueuedSend>;
      /** When true, `POST /api/threads/:id/messages` answers 500 (after recording the request). */
      failSends: boolean;
      /** Every valid `PATCH /api/threads/:id`, in order. */
      patches: (PatchThreadRequest & { threadId: string })[];
      /** Every valid tag accept or dismiss (FR-11a), in order. */
      tagActions: TagAction[];
      models: ListModelsResponse;
      /** Plan-to-review rows for Next, from {@link MockApiOptions.nextPlanRows}. */
      nextPlanRows: NextRow[];
      /** Plan cards by thread id; edit it, then call `pushPlans`. */
      threadPlans: Record<string, PlanView[]>;
    };
  /** Push `next.rows` to every graph topic, as the server does when a row changes. */
  pushNextRows(): void;
  /** Push a thread's `thread.plans` to its subscribers, as the server does when a plan changes. */
  pushPlans(threadId: string): void;
  /** Push `projects.needsYou` to the `projects` topic, as the server does when a count changes. */
  pushProjectsNeedsYou(): void;
}

const MOCK_SESSION: MockSession = {
  session: {
    id: "session-1",
    userId: "owner",
    expiresAt: new Date(Date.UTC(2030, 0, 1)).toISOString(),
  },
  user: { id: "owner", name: "Owner", email: "owner@pi-canopy.local" },
};

const VerifyBodySchema = z.object({ token: z.string() });

/** The mock's key for the all-roots graph topic in {@link MockSocket.graphTopics}. */
const ALL_ROOTS = "*";
/** The prefix of a project's all-roots graph topic in {@link MockSocket.graphTopics}. */
const PROJECT_TOPIC = "project:";

/** The {@link MockSocket.graphTopics} key for a graph subscription. */
function graphTopicKey({ rootId, projectId }: { rootId?: string; projectId?: string }): string {
  if (rootId !== undefined) return rootId;
  return projectId === undefined ? ALL_ROOTS : `${PROJECT_TOPIC}${projectId}`;
}

function apiError(status: number, code: ApiError["error"]["code"], message: string) {
  return HttpResponse.json({ error: { code, message } } satisfies ApiError, { status });
}

/**
 * The mocked sync socket. Linked once per module: each `ws.link` adds a listener to msw's
 * module-level `BroadcastChannel` that is never removed, so linking per `createMockApi` passed
 * Node's limit of 10 listeners. `window.location.origin` is fixed for a page or test file.
 */
const sync = ws.link(`${window.location.origin.replace(/^http/, "ws")}/ws`);

/**
 * msw handlers for `/api/auth/*` (better-auth) and the M1 `/api/*` routes, built from the shared
 * schemas: responses are parsed through the response schema so the mock cannot drift from the
 * contract. A request to `/api/*` without a session gets a 401 `ApiError`, like the server.
 */
export function createMockApi(options: MockApiOptions = {}): MockApi {
  const state: MockApi["state"] = {
    signedIn: options.signedIn ?? false,
    oneTimeTokens: new Set(options.oneTimeTokens ?? []),
    roots: [...(options.roots ?? [])],
    threads: [...(options.threads ?? [])],
    verifyCalls: [],
    createRootRequestIds: [],
    threadViews: { ...options.threadViews },
    sockets: [],
    sentMessages: [],
    aborts: [],
    starts: [],
    queuedBuilds: new Map(),
    failSends: false,
    patches: [],
    tagActions: [],
    models: options.models ?? MOCK_MODELS,
    nextPlanRows: [...(options.nextPlanRows ?? [])],
    threadPlans: structuredClone(options.threadPlans ?? {}),
    forkGroups: structuredClone(options.forkGroups ?? []),
    forkCalls: [],
    splitMs: options.splitMs ?? 1_500,
    splitFailures: options.splitFailures ?? 0,
    completeMs: options.completeMs ?? 0,
    summaries: { ...options.summaries },
    pulls: [],
    ...projectsMockState(options),
  };
  const rootProjects = options.rootProjects ?? MOCK_ROOT_PROJECTS;
  const projectOfRoot = (rootId: string) => rootProjects[rootId] ?? MOCK_PROJECT_ID;
  const inProject = (projectId: string | undefined, rootId: string) =>
    projectId === undefined || projectOfRoot(rootId) === projectId;
  const projectThreads = (projectId: string | undefined) =>
    state.threads.filter(
      (t) => !t.archived && (projectId === undefined || projectOfRoot(t.rootId) === projectId),
    );
  const latency = options.latencyMs ?? 0;
  const wait = () => (latency > 0 ? delay(latency) : Promise.resolve());
  /** The project of a `"project:<id>"` graph topic key; undefined for a root or every root. */
  const projectOfTopic = (topic: string) =>
    topic.startsWith(PROJECT_TOPIC) ? topic.slice(PROJECT_TOPIC.length) : undefined;
  /** The `reset` patch for one graph topic key; a project topic keeps only its roots' nodes. */
  const graphPatchFor = (topic: string): GraphPatchMessage => {
    const rootId = topic === ALL_ROOTS || topic.startsWith(PROJECT_TOPIC) ? undefined : topic;
    const patch = mockGraphPatch(rootId, Date.now(), state.threads);
    const projectId = projectOfTopic(topic);
    if (projectId === undefined) return patch;
    const nodes = (patch.upsertNodes ?? []).filter((n) => inProject(projectId, n.rootId));
    const ids = new Set(nodes.map((n) => n.id));
    const edges = (patch.upsertEdges ?? []).filter((e) => ids.has(e.source));
    return { ...patch, upsertNodes: nodes, upsertEdges: edges };
  };
  /** The server pushes a node's new mode or lifecycle to its graph; the mock resends the root. */
  const pushRootGraph = (rootId: string) => {
    const patch = mockGraphPatch(rootId, Date.now(), state.threads);
    state.sockets.forEach((socket) => socket.send(patch));
    pushNextRows();
    pushProjectsNeedsYou();
  };
  /** `next.rows` for one graph topic key: a root id, `"*"`, or `"project:<id>"`. */
  const nextRowsFor = (topic: string): NextRowsMessage => {
    const projectId = projectOfTopic(topic);
    const message = mockNextRowsMessage({
      threads: state.threads,
      rootId: topic === ALL_ROOTS || projectId !== undefined ? undefined : topic,
      planRows: state.nextPlanRows,
    });
    if (projectId === undefined) return message;
    return { ...message, rows: message.rows.filter((row) => inProject(projectId, row.rootId)) };
  };
  /** Every listed project's needs-you count (FR-P5); removed projects are left out. */
  const projectsNeedsYouMessage = (): ProjectsNeedsYouMessage => ({
    type: "projects.needsYou",
    projects: state.settings.projects
      .filter((project) => project.removedAt === undefined)
      .map((project) => ({
        projectId: project.id,
        needsYou: projectThreads(project.id).filter((t) => t.status.kind === "needs_you").length,
      })),
  });
  function pushProjectsNeedsYou() {
    const message = projectsNeedsYouMessage();
    state.sockets.filter((s) => s.projectsTopic).forEach((s) => s.send(message));
  }
  const plansMessage = (threadId: string): ThreadPlansMessage => ({
    type: "thread.plans",
    id: threadId,
    plans: state.threadPlans[threadId] ?? [],
  });
  const pushPlans = (threadId: string) =>
    state.sockets
      .filter((s) => s.subscribed.has(threadId))
      .forEach((s) => s.send(plansMessage(threadId)));
  function pushNextRows() {
    state.sockets.forEach((socket) =>
      socket.graphTopics.forEach((topic) => socket.send(nextRowsFor(topic))),
    );
  }

  const fakeReply = (threadId: string, message: QueuedSend, stepMs: number) =>
    streamFakeReply({
      views: state.threadViews,
      threadId,
      message,
      stepMs,
      broadcast: (frame) =>
        state.sockets.filter((s) => s.subscribed.has(threadId)).forEach((s) => s.send(frame)),
    });
  /**
   * A worktree is free: the queued build runs. Like the server, the message lands in the
   * transcript first, then the status leaves `queued`.
   */
  const startBuild = (threadId: string) => {
    const message = startQueuedBuild(state, threadId);
    if (message === undefined) return;
    void fakeReply(threadId, message, options.fakeReplies?.stepMs ?? 0);
    const rootId = state.threads.find((t) => t.id === threadId)?.rootId;
    if (rootId !== undefined) pushRootGraph(rootId);
  };

  const handlers: AnyHandler[] = [
    // The sync socket (spec §5.5): a subscribe to a thread gets its `thread.value`.
    sync.addEventListener("connection", ({ client }) => {
      if (!state.signedIn) {
        client.close(4401, "unauthorized");
        return;
      }
      const socket: MockSocket = {
        received: [],
        subscribed: new Set(),
        graphTopics: new Set(),
        projectsTopic: false,
        send: (message) => client.send(JSON.stringify(message)),
        close: (code, reason) => client.close(code, reason),
      };
      state.sockets.push(socket);
      client.addEventListener("close", () => {
        socket.subscribed.clear();
        socket.graphTopics.clear();
        socket.projectsTopic = false;
      });
      client.addEventListener("message", (event) => {
        if (typeof event.data !== "string") return;
        const message = ClientMessageSchema.safeParse(JSON.parse(event.data));
        if (!message.success) return;
        socket.received.push(message.data);
        const { type, subscription } = message.data;
        if (subscription.topic === "graph") {
          const topic = graphTopicKey(subscription);
          if (type === "subscribe") {
            socket.graphTopics.add(topic);
            socket.send(graphPatchFor(topic));
            socket.send(nextRowsFor(topic));
          } else {
            socket.graphTopics.delete(topic);
          }
          return;
        }
        if (subscription.topic === "projects") {
          socket.projectsTopic = type === "subscribe";
          if (socket.projectsTopic) socket.send(projectsNeedsYouMessage());
          return;
        }
        if (type === "unsubscribe") {
          socket.subscribed.delete(subscription.id);
          return;
        }
        const value = state.threadViews[subscription.id];
        if (value === undefined) {
          socket.send({
            type: "error",
            code: "not_found",
            message: "No such thread",
            subscription,
          });
        } else {
          socket.subscribed.add(subscription.id);
          socket.send({ type: "thread.value", id: subscription.id, value });
          socket.send(forksMessage(state, subscription.id));
          socket.send(plansMessage(subscription.id));
        }
      });
    }),

    http.get("/api/auth/get-session", async () => {
      await wait();
      return HttpResponse.json(state.signedIn ? MOCK_SESSION : null);
    }),

    http.post("/api/auth/one-time-token/verify", async ({ request }) => {
      await wait();
      const body = VerifyBodySchema.safeParse(await request.json());
      if (!body.success) {
        return HttpResponse.json(
          { code: "VALIDATION_ERROR", message: "Invalid body" },
          { status: 400 },
        );
      }
      state.verifyCalls.push(body.data.token);
      if (!state.oneTimeTokens.delete(body.data.token)) {
        return HttpResponse.json(
          { code: "INVALID_TOKEN", message: "Invalid token" },
          { status: 400 },
        );
      }
      state.signedIn = true;
      // The real server sets an httpOnly cookie here. The mock keeps the session in `state`
      // instead: msw would emulate a Set-Cookie header by writing it to localStorage.
      return HttpResponse.json(MOCK_SESSION);
    }),

    http.all("/api/*", ({ request }) => {
      if (new URL(request.url).pathname.startsWith("/api/auth/")) return undefined;
      if (!state.signedIn) return apiError(401, "unauthorized", "Sign in by pairing this device.");
      return undefined;
    }),

    http.get("/api/roots", async ({ request }) => {
      await wait();
      const url = new URL(request.url);
      const query = ListRootsQuerySchema.safeParse(Object.fromEntries(url.searchParams));
      if (!query.success) return apiError(400, "bad_request", query.error.message);
      const roots = state.roots
        .filter((root) => inProject(query.data.projectId, root.id))
        .map((root) => ({ ...root, projectId: root.projectId ?? projectOfRoot(root.id) }))
        .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt);
      return HttpResponse.json(ListRootsResponseSchema.parse({ roots }));
    }),

    http.get("/api/threads", async ({ request }) => {
      await wait();
      const url = new URL(request.url);
      const query = ListThreadsQuerySchema.safeParse(Object.fromEntries(url.searchParams));
      if (!query.success) return apiError(400, "bad_request", query.error.message);
      const threads = state.threads
        .filter((t) => (query.data.archived ?? false) || !t.archived)
        .filter((t) => query.data.rootId === undefined || t.rootId === query.data.rootId)
        .filter((t) => inProject(query.data.projectId, t.rootId))
        .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt);
      return HttpResponse.json(ListThreadsResponseSchema.parse({ threads }));
    }),

    http.get("/api/tracker", async ({ request }) => {
      await wait();
      const url = new URL(request.url);
      const query = TrackerQuerySchema.safeParse(Object.fromEntries(url.searchParams));
      if (!query.success) return apiError(400, "bad_request", query.error.message);
      const rows = mockTrackerRows({
        threads: state.threads,
        roots: state.roots,
        rootId: query.data.rootId,
        archived: query.data.archived,
      }).filter((row) => inProject(query.data.projectId, row.rootId));
      return HttpResponse.json(TrackerResponseSchema.parse({ rows }));
    }),

    http.post("/api/roots", async ({ request }) => {
      await wait();
      const body = CreateRootRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      state.createRootRequestIds.push(body.data.requestId);
      if (body.data.repoPath.includes("not-a-repo")) {
        return apiError(400, "repo_invalid", `${body.data.repoPath} is not a git repository.`);
      }
      const now = Date.now();
      const id = `root-${state.roots.length + 1}-${now}`;
      const root: RootSummary = {
        id,
        title: body.data.title,
        repo: {
          path: body.data.repoPath,
          baseBranch: body.data.baseBranch ?? "main",
          baseSha: "0000000",
        },
        baseShortSha: "0000000",
        createdAt: now,
        lastActivityAt: now,
        threadCount: 1,
        statusCounts: { [body.data.message ? "discussing" : "idle"]: 1 },
      };
      state.roots.push(root);
      state.threads.push({
        id,
        rootId: id,
        parentId: null,
        kind: "head",
        title: body.data.title,
        mode: "discuss",
        lifecycle: "active",
        archived: false,
        messageCount: body.data.message ? 1 : 0,
        status: body.data.message ? { kind: "discussing" } : { kind: "idle" },
        dependsOn: [],
        pulledFrom: [],
        settings: defaultRunSettingsView(),
        lastActivityAt: now,
      });
      return HttpResponse.json(CreateRootResponseSchema.parse({ root }), { status: 201 });
    }),

    http.post("/api/threads/:id/messages", async ({ request, params }) => {
      await wait();
      const body = SendMessageRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      state.sentMessages.push({ ...body.data, threadId: String(params.id) });
      if (state.failSends) return apiError(500, "internal", "The model provider is unavailable.");
      if (body.data.whenBusy === "interrupt") interruptMockRun(state, String(params.id));
      // W5.1/W5.2 like the server: the first send activates a draft, unless it waits on a sibling.
      const index = state.threads.findIndex((thread) => thread.id === String(params.id));
      const target = state.threads[index];
      if (target?.lifecycle === "draft") {
        if (target.status.kind === "waiting_on_sibling" && body.data.startAnyway !== true) {
          return apiError(409, "waiting_on_sibling", "1 dependency isn't Done");
        }
        state.threads[index] = { ...target, lifecycle: "active", status: { kind: "idle" } };
      }
      // A send with `mode` switches the thread to it (§12.4), like the server.
      const sent = state.threads[index];
      if (sent !== undefined && body.data.mode !== undefined) {
        state.threads[index] = { ...sent, mode: body.data.mode };
      }
      const queued = state.threads[index];
      if (queued !== undefined && waitsInQueue(queued, body.data)) {
        // W7.2: it waits for a worktree; the list row carries the message until the run starts.
        enqueueBuild(state, index, body.data);
        pushRootGraph(queued.rootId);
        if (options.buildQueueMs !== undefined) {
          setTimeout(() => startBuild(queued.id), options.buildQueueMs);
        }
        return HttpResponse.json({ ok: true });
      }
      const after = state.threads[index];
      if (after !== undefined && after !== target) pushRootGraph(after.rootId);
      if (options.fakeReplies !== undefined) {
        fakeReply(String(params.id), body.data, options.fakeReplies.stepMs);
      }
      return HttpResponse.json({ ok: true });
    }),

    // W11.2 Start on a Ready row: the brief goes out as the first message, like auto-start.
    http.post("/api/threads/:id/start", async ({ request, params }) => {
      await wait();
      const body = StartThreadRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const threadId = String(params.id);
      state.starts.push({ threadId, requestId: body.data.requestId });
      const index = state.threads.findIndex((thread) => thread.id === threadId);
      const target = state.threads[index];
      if (target === undefined) return apiError(404, "not_found", "No such thread.");
      if (target.status.kind !== "ready") {
        return apiError(409, "conflict", "The thread isn't Ready.");
      }
      state.threads[index] = {
        ...target,
        lifecycle: "active",
        autoStart: false,
        messageCount: target.messageCount + 1,
        status: target.mode === "build" ? { kind: "building" } : { kind: "discussing" },
        lastActivityAt: Date.now(),
      };
      pushRootGraph(target.rootId);
      return HttpResponse.json({ ok: true });
    }),

    http.post("/api/threads/:id/abort", async ({ request, params }) => {
      await wait();
      const body = AbortRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const threadId = String(params.id);
      state.aborts.push({ threadId, requestId: body.data.requestId });
      // On a queued thread, abort cancels the queue item and its waiting message (W7.2).
      if (cancelQueuedBuild(state, threadId)) {
        const rootId = state.threads.find((t) => t.id === threadId)?.rootId;
        if (rootId !== undefined) pushRootGraph(rootId);
      }
      return HttpResponse.json({ ok: true });
    }),

    http.patch("/api/threads/:id", async ({ request, params }) => {
      await wait();
      const body = PatchThreadRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const threadId = String(params.id);
      const current = state.threads.find((t) => t.id === threadId);
      if (current === undefined) return apiError(404, "not_found", "No such thread");
      if (body.data.dependsOn !== undefined) {
        const rejected = dependsOnRejection(state.threads, threadId, body.data.dependsOn);
        if (rejected !== null) return apiError(400, rejected.code, rejected.message);
      }
      state.patches.push({ ...body.data, threadId });
      const updated = patchThread(current, body.data);
      state.threads = state.threads.map((t) => (t.id === threadId ? updated : t));
      if (body.data.dependsOn !== undefined) {
        const patch = dependsOnGraphPatch(state.threads, updated);
        state.sockets.forEach((socket) => socket.send(patch));
      }
      if (updated.mode !== current.mode || body.data.tags !== undefined) {
        pushRootGraph(updated.rootId);
      }
      return HttpResponse.json(PatchThreadResponseSchema.parse({ thread: updated }));
    }),

    // Accept or dismiss a suggested tag (FR-11a).
    ...tagHandlers({
      state,
      wait,
      apiError,
      onChanged: (thread) => pushRootGraph(thread.rootId),
    }),

    http.get("/api/models", async () => {
      await wait();
      return HttpResponse.json(ListModelsResponseSchema.parse(state.models));
    }),

    // Forks, side quests, Complete, Drop and Cancel fork (M2).
    ...forkHandlers({
      state,
      wait,
      broadcast: (threadId, frame) =>
        state.sockets.filter((s) => s.subscribed.has(threadId)).forEach((s) => s.send(frame)),
      pushGraph: (rootId) => pushRootGraph(rootId),
    }),

    // Pull a Done thread's summary (W10.2).
    ...lineageHandlers({
      state,
      wait,
      apiError,
      broadcast: (threadId, frame) =>
        state.sockets.filter((s) => s.subscribed.has(threadId)).forEach((s) => s.send(frame)),
      onPulled: (threadId) =>
        state.sockets
          .filter((s) => s.subscribed.has(threadId))
          .forEach((s) => s.send(forksMessage(state, threadId))),
    }),

    // Plan Launch, Save, Discard and Restore (W12).
    ...plansHandlers({ threadPlans: state.threadPlans, wait, pushPlans }),
    // One project list: `projectsHandlers` lists and patches it, `settingsHandlers` adds and removes.
    ...projectsHandlers({
      state,
      needsYou: (projectId) =>
        projectThreads(projectId).filter((t) => t.status.kind === "needs_you").length,
      counts: (projectId) => ({
        running: projectThreads(projectId).filter((t) =>
          ["building", "discussing", "splitting", "completing"].includes(t.status.kind),
        ).length,
        queued: projectThreads(projectId).filter((t) => t.status.kind === "queued").length,
      }),
    }),
    ...settingsHandlers(state.settings),
    ...improveHandlers({ improve: options.improve, state, wait }),
    ...featureRootsHandlers({ state, wait, onChanged: pushRootGraph }),
  ];

  return {
    handlers,
    state,
    startQueuedBuild: startBuild,
    pushNextRows,
    pushPlans,
    pushProjectsNeedsYou,
  };
}

/** A PATCH applied to a list row. A `null` setting clears the override: the mock's default. */
function patchThread(thread: ChatListItem, patch: PatchThreadRequest): ChatListItem {
  const d = defaultRunSettingsView();
  const c = patch.settings ?? {};
  const t = thread.settings;
  // `undefined` keeps the thread's value; `null` clears the override.
  const settings: RunSettingsView = {
    model: c.model === undefined ? t.model : c.model,
    thinkingLevel: c.thinkingLevel === undefined ? t.thinkingLevel : c.thinkingLevel,
    needsYouMode:
      c.needsYouMode === undefined ? t.needsYouMode : (c.needsYouMode ?? d.needsYouMode),
    buildExecution:
      c.buildExecution === undefined ? t.buildExecution : (c.buildExecution ?? d.buildExecution),
    autoComplete:
      c.autoComplete === undefined ? t.autoComplete : (c.autoComplete ?? d.autoComplete),
    extraInstructions:
      c.extraInstructions === undefined ? t.extraInstructions : c.extraInstructions,
  };
  return {
    ...(patch.tags === undefined ? thread : withTags(thread, patch.tags)),
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.mode === undefined ? {} : { mode: patch.mode }),
    ...(patch.dependsOn === undefined ? {} : { dependsOn: patch.dependsOn }),
    ...(patch.archived === undefined ? {} : { archived: patch.archived }),
    settings,
  };
}
