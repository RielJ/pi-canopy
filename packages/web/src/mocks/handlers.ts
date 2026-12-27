import type { CreateRootRequest } from "@pi-canopy/shared/tree/tree-requests";
import type { ListBranchesResponse } from "@pi-canopy/shared/projects/project-requests";
import type { SendMessageRequest } from "@pi-canopy/shared/threads/message-requests";
import type { ModelsView } from "@pi-canopy/shared/settings/models";
import type { PatchThreadRequest } from "@pi-canopy/shared/threads/thread-requests";
import type { PlanView } from "@pi-canopy/shared/plans/plan-view";
import type { NextRow } from "@pi-canopy/shared/sync/next-rows";
import type { Shell } from "@pi-canopy/shared/shells/shell";
import { shellsHandlers, shellsMockState, type ShellsMockState } from "./shells-mock";
import {
  ClientMessageSchema,
  type NextRowsMessage,
  type ProjectsNeedsYouMessage,
  type ThreadPlansMessage,
  type TreePatchMessage,
  type TreesPatchMessage,
} from "@pi-canopy/shared/sync/sync";
import {
  type RunSettingsView,
  defaultRunSettingsView,
} from "@pi-canopy/shared/settings/run-settings";
import { ThinkingLevelSchema } from "@/features/run-settings/thinking-level";
import { http, HttpResponse, delay, ws, type AnyHandler } from "msw";
import { z } from "zod";
import type { Task } from "@pi-canopy/shared/tasks/task";
import { tagHandlers, withTags, type TagAction } from "./tags-mock";
import { createTreeCloseMock } from "./tree-close-mock";
import {
  createTasksMock,
  Refusal,
  tasksMockState,
  tasksResetMessage,
  type TasksMockState,
} from "./tasks-mock";
import {
  cancelQueuedBuild,
  enqueueBuild,
  startQueuedBuild,
  waitsInQueue,
  type QueuedSend,
} from "./build-queue-mock";
import { streamFakeReply } from "./fake-reply";
import { interruptMockRun } from "./live-mock";
import { previewsHandlers } from "./previews-mock";
import { threadStatsHandlers } from "./thread-stats-mock";
import { changesHandlers } from "./changes-mock";
import { diffHandlers } from "./diff-mock";
import type { ChatListItem } from "./chat-list-item";
import type { RootSummary } from "./root-summary";
import { mockContractRoute, mockError } from "./mock-route";
import { plansHandlers } from "./plans-mock";
import { approvalHandlers, withApprovals, type ApprovalCall } from "./approval-mock";
import { askHandlers, withAsks, type AskAnswerCall } from "./ask-mock";
import type { OpenAskView } from "@pi-canopy/shared/canopy-tools/messaging";
import type { NeedsYouView } from "@pi-canopy/shared/needs-you/needs-you";
import { withAskAnswered } from "./needs-you-mock";
import { outsideReadHandlers, type OutsideReadCall } from "./outside-read-mock";
import { projectSetupHandlers } from "./project-setup-mock";
import { settingsHandlers } from "./settings-mock";
import {
  deviceSessionsHandlers,
  deviceSessionsMockState,
  MOCK_CURRENT_SESSION_ID,
  type DeviceSessionsMockState,
  type MockDeviceSession,
} from "./device-sessions-mock";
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
import { isArchivedInTree, withArchivedAncestor } from "./archive-tree";
import { mockChatRows, mockNextRowsMessage } from "./tracker-mock";
import {
  savedSessionsHandlers,
  savedSessionsMockState,
  type SavedSessionsMockOptions,
  type SavedSessionsMockState,
} from "./saved-sessions-mock";
import { treeSummaryOf } from "./tree-summary";
import { startedSessionsHandlers } from "./started-sessions-mock";
import { featureRootsHandlers } from "./feature-roots-mock";
import { createReviewMock } from "./review-mock";
import { createInstallsAddMockState, installsAddHandlers } from "./installs-add-mock";
import {
  addManagedFixtures,
  createInstallsManageMockState,
  installsManageHandlers,
} from "./installs-manage-mock";
import {
  dependsOnGraphPatch,
  dependsOnRejection,
  lineageHandlers,
  type LineageMockState,
} from "./lineage-mock";
import {
  BUILD_QUEUED_KEY,
  buildQueuedRows,
  chatRowOf,
  composerOf,
  snapshotMessage,
  threadHeader,
  type ThreadView,
  threadView,
  userEntry,
} from "./thread-fixtures";
import {
  updateHandlers,
  updateMockState,
  type UpdateMockOptions,
  type UpdateMockState,
} from "./update-mock";
import {
  pairLinkHandlers,
  pairLinkMockState,
  type PairLinkMockOptions,
  type PairLinkMockState,
} from "./pair-link-mock";
import { cardsHandlers, cardsMockState, type CardsMockState } from "./cards-mock";
import {
  archiveHandlers,
  archiveMockState,
  type ArchiveMockOptions,
  type ArchiveMockState,
} from "./archive-mock";
import {
  backgroundRunsHandlers,
  backgroundRunsMockState,
  withRunBadges,
  type BackgroundRunsMockOptions,
  type BackgroundRunsMockState,
} from "./background-runs-mock";

/** Same shape the auth feature reads from better-auth `get-session` and `one-time-token/verify`. */
export interface MockSession {
  session: { id: string; userId: string; expiresAt: string };
  user: { id: string; name: string; email: string };
}

export interface MockApiOptions
  extends
    ProjectsMockOptions,
    SavedSessionsMockOptions,
    ArchiveMockOptions,
    BackgroundRunsMockOptions {
  /** The owner's sessions for `GET /api/auth/list-sessions`. Default: this Mac and an iPhone. */
  deviceSessions?: MockDeviceSession[];
  /** The shells there are. Default none. */
  shells?: Shell[];
  /**
   * Root id to project id. A root not listed belongs to {@link MOCK_PROJECT_ID}. Default:
   * {@link MOCK_ROOT_PROJECTS}, which gives `p-ship` the sample `root-docs`.
   */
  rootProjects?: Record<string, string>;
  /**
   * Seed Settings with pi-canopy-installed skills and packages (Update, Uninstall, restart banner).
   * The dev mock app turns it on; tests opt in, so plain settings tests keep their rows.
   */
  managedInstalls?: boolean;
  signedIn?: boolean;
  /**
   * What `POST /api/auth/tailscale/sign-in` answers. Default `refused`: the device did not come
   * through `tailscale serve`, like a plain dev server.
   */
  tailscaleSignIn?: "signs-in" | "device-signed-out" | "refused";
  /** The sign-in PIN; null when none is set. Absent: this browser is not on canopy's machine. */
  pin?: string | null;
  /** What the sign-in screen tells the user to run. Default `bun canopy`. */
  canopyCommand?: string;
  /** Valid one-time tokens. Each works once. */
  oneTimeTokens?: string[];
  roots?: RootSummary[];
  threads?: ChatListItem[];
  /** The open ask between nodes of each parked thread, by thread id (C5b). */
  asks?: Record<string, OpenAskView>;
  /** What waits on the user, by the thread whose page shows it; sent on subscribe. */
  needsYou?: Record<string, NeedsYouView>;
  /** Artificial latency in ms, so dev shows loading states. */
  latencyMs?: number;
  /** The `thread.snapshot` body per thread id, sent on subscribe (see `@/mocks/thread-fixtures`). */
  threadViews?: Record<string, ThreadView>;
  /** Answer each sent message with a canned reply streamed over `/ws`, one word per `stepMs`. */
  fakeReplies?: { stepMs: number };
  /** Opt-in deterministic effects for an interactive mock-only demo. */
  scenario?: MockScenario;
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
  /** `GET /api/models?harness=pi`. Default: {@link MOCK_MODELS}. */
  models?: ModelsView;
  /** `GET /api/projects/:id/branches`, the same for every project. Default: {@link MOCK_BRANCHES}. */
  branches?: ListBranchesResponse;
  /** A queued build starts this many ms after its send. Default: never (call `startQueuedBuild`). */
  buildQueueMs?: number;
  /** Plan-to-review rows for Next (W11.2); the other groups come from the threads' statuses. */
  nextPlanRows?: NextRow[];
  /** Plan cards by thread id, pushed as `thread.plans` on subscribe and by `pushPlans`. */
  threadPlans?: Record<string, PlanView[]>;
  /** Every project's tasks (tracker spec FR-T1), served by `./tasks-mock`. */
  tasks?: Task[];
  /** The ⋯ menu's update row (`GET`/`POST /api/server/update`), served by `./update-mock`. */
  update?: UpdateMockOptions;
  /** `POST /api/pair-links` for the Pair a device dialog, served by `./pair-link-mock`. */
  pairLink?: PairLinkMockOptions;
}

/** Three models, the first the default, for the model pickers . */
export const MOCK_MODELS: ModelsView = {
  harness: "pi",
  models: [
    {
      provider: "anthropic",
      id: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      shortName: "opus-5.5",
      thinkingLevels: ["off", "low", "medium", "high"],
    },
    {
      provider: "google",
      id: "gemini-3-pro",
      name: "Gemini 3 Pro",
      shortName: "gemini-3-pro",
      thinkingLevels: ["off", "low", "high"],
    },
    {
      provider: "openai",
      id: "gpt-5.6",
      name: "GPT 5.6",
      shortName: "gpt-5.6",
      thinkingLevels: ["off"],
    },
  ],
  defaultModel: { provider: "anthropic", id: "claude-opus-5-5" },
};

/** Three branches with `main` checked out, for the New chat branch picker. */
export const MOCK_BRANCHES: ListBranchesResponse = {
  branches: ["main", "feat/graph-tooltip", "fix/login"],
  current: "main",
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
  /** Project ids whose `tasks` topic this connection is subscribed to (tracker FR-R11). */
  tasksTopics: Set<string>;
  send(message: unknown): void;
  close(code: number, reason?: string): void;
}

export interface MockScenario {
  /** Choose mock model text for one thread; `undefined` keeps the ordinary canned reply. */
  replyText?: (threadId: string) => string | undefined;
  /** Mutate mock state after the streamed reply finishes. */
  afterReply?: (threadId: string, state: MockApi["state"]) => void;
  /**
   * Mutate mock state after the first successful launch of a pending plan. `push` lets a later,
   * timed change reach open sockets the way server updates do.
   */
  afterPlanLaunch?: (plan: PlanView, state: MockApi["state"], push: MockScenarioPush) => void;
}

/** Socket pushes a scenario may call after it changes state outside a request. */
export interface MockScenarioPush {
  /** Resend a root's graph, next rows, and needs-you counts. */
  rootGraph(rootId: string): void;
  /** Resend a thread's plan cards. */
  plans(threadId: string): void;
}

export interface MockApi {
  handlers: AnyHandler[];
  /** A worktree is free: the thread's queued build starts (message first, then the status). */
  startQueuedBuild(threadId: string): void;
  state: ForkMockState &
    ProjectsMockState &
    LineageMockState &
    TasksMockState &
    CardsMockState &
    SavedSessionsMockState &
    ArchiveMockState &
    BackgroundRunsMockState &
    ShellsMockState &
    DeviceSessionsMockState & {
      signedIn: boolean;
      tailscaleSignIn: NonNullable<MockApiOptions["tailscaleSignIn"]>;
      /** How many times the app called `POST /api/auth/tailscale/sign-in`. */
      tailscaleSignInCalls: number;
      pin: string | null | undefined;
      oneTimeTokens: Set<string>;
      roots: RootSummary[];
      threads: ChatListItem[];
      /** Every token posted to the verify endpoint, in order. */
      verifyCalls: string[];
      /** Every `requestId` posted to `POST /api/roots`. */
      createRootRequestIds: string[];
      /** Every valid `POST /api/roots` body, in order. */
      createRootRequests: CreateRootRequest[];
      threadViews: Record<string, ThreadView>;
      /** Every `/ws` connection, oldest first. */
      sockets: MockSocket[];
      /** Every valid `POST /api/threads/:id/messages`, in order. */
      sentMessages: (SendMessageRequest & { threadId: string })[];
      /** Every valid `POST /api/threads/:id/abort`, in order. */
      aborts: { threadId: string; requestId: string }[];
      /** Every valid `POST /api/threads/:id/start`, in order. */
      starts: { threadId: string; requestId: string }[];
      /** Every valid `POST /api/threads/:id/retry`, in order. */
      retries: { threadId: string; requestId: string }[];
      /** Every `POST /api/threads/:id/compact`, by thread id, in order. */
      compacts: string[];
      /** Every valid `POST /api/threads/:id/outside-reads`, in order. */
      outsideReads: OutsideReadCall[];
      /** Every valid `POST /api/threads/:id/approvals`, in order. */
      approvalCalls: ApprovalCall[];
      /** Every valid `POST /api/threads/:id/ask-answer`, in order. */
      askCalls: AskAnswerCall[];
      /** Open asks between nodes, by asking thread id; the graph carries them on each node. */
      asks: Map<string, OpenAskView>;
      /** What waits on the user, by the thread whose page shows it. */
      needsYou: Record<string, NeedsYouView>;
      /** Build sends waiting in the queue, by thread id (see `./build-queue-mock`). */
      queuedBuilds: Map<string, QueuedSend>;
      /** When true, `POST /api/threads/:id/messages` answers 500 (after recording the request). */
      failSends: boolean;
      /** Every valid `PATCH /api/threads/:id`, in order. */
      patches: (PatchThreadRequest & { threadId: string })[];
      /** Every valid tag accept or dismiss (FR-11a), in order. */
      tagActions: TagAction[];
      models: ModelsView;
      branches: ListBranchesResponse;
      /** Plan-to-review rows for Next, from {@link MockApiOptions.nextPlanRows}. */
      nextPlanRows: NextRow[];
      /** Plan cards by thread id; edit it, then call `pushPlans`. */
      threadPlans: Record<string, PlanView[]>;
      /** The ⋯ menu's update row. */
      update: UpdateMockState;
      /** Pair a device: what each mint answers, and how many links were minted. */
      pairLink: PairLinkMockState;
    };
  /** Push `next.rows` to every graph topic, as the server does when a row changes. */
  pushNextRows(): void;
  /** Push a thread's `thread.header`, `thread.composer` and queued row after its list row changed. */
  pushThread(threadId: string): void;
  /** Push a thread's `thread.plans` to its subscribers, as the server does when a plan changes. */
  pushPlans(threadId: string): void;
  /** Push `projects.needsYou` to the `projects` topic, as the server does when a count changes. */
  pushProjectsNeedsYou(): void;
  /** `threadId` takes a task (FR-T3), or the refusal (`task_taken`, `not_found`) the server sends. */
  takeTask: ReturnType<typeof createTasksMock>["take"];
}

const MOCK_SESSION: MockSession = {
  session: {
    id: MOCK_CURRENT_SESSION_ID,
    userId: "owner",
    expiresAt: new Date(Date.UTC(2030, 0, 1)).toISOString(),
  },
  user: { id: "owner", name: "Owner", email: "owner@pi-canopy.local" },
};

const VerifyBodySchema = z.object({ token: z.string() });
const PinBodySchema = z.object({ pin: z.string() });

/** The mock's key for the all-roots graph topic in {@link MockSocket.graphTopics}. */
const ALL_ROOTS = "*";
/** The prefix of a project's all-roots graph topic in {@link MockSocket.graphTopics}. */
const PROJECT_TOPIC = "project:";

/** The {@link MockSocket.graphTopics} key for a graph subscription. */
function graphTopicKey({ rootId, projectId }: { rootId?: string; projectId?: string }): string {
  if (rootId !== undefined) return rootId;
  return projectId === undefined ? ALL_ROOTS : `${PROJECT_TOPIC}${projectId}`;
}

/**
 * The mocked sync socket. Linked once per module: each `ws.link` adds a listener to msw's
 * module-level `BroadcastChannel` that is never removed, so linking per `createMockApi` passed
 * Node's limit of 10 listeners. The browser origin is fixed for a page; contract tests use the
 * loopback fallback without opening a socket.
 */
const mockOrigin = globalThis.location?.origin ?? "http://127.0.0.1";
const sync = ws.link(`${mockOrigin.replace(/^http/, "ws")}/ws`);

/**
 * msw handlers for `/api/auth/*` (better-auth) and the M1 `/api/*` routes, built from the shared
 * schemas: responses are parsed through the response schema so the mock cannot drift from the
 * contract. A request to `/api/*` without a session gets a 401 `ApiError`, like the server.
 */
export function createMockApi(options: MockApiOptions = {}): MockApi {
  const state: MockApi["state"] = {
    signedIn: options.signedIn ?? false,
    tailscaleSignIn: options.tailscaleSignIn ?? "refused",
    tailscaleSignInCalls: 0,
    pin: options.pin,
    oneTimeTokens: new Set(options.oneTimeTokens ?? []),
    roots: [...(options.roots ?? [])],
    threads: [...(options.threads ?? [])],
    verifyCalls: [],
    createRootRequestIds: [],
    createRootRequests: [],
    threadViews: { ...options.threadViews },
    sockets: [],
    sentMessages: [],
    aborts: [],
    starts: [],
    retries: [],
    compacts: [],
    outsideReads: [],
    approvalCalls: [],
    askCalls: [],
    asks: new Map(Object.entries(options.asks ?? {})),
    needsYou: { ...options.needsYou },
    queuedBuilds: new Map(),
    failSends: false,
    patches: [],
    tagActions: [],
    models: options.models ?? MOCK_MODELS,
    branches: options.branches ?? MOCK_BRANCHES,
    nextPlanRows: [...(options.nextPlanRows ?? [])],
    threadPlans: structuredClone(options.threadPlans ?? {}),
    forkGroups: structuredClone(options.forkGroups ?? []),
    forkCalls: [],
    splitMs: options.splitMs ?? 1_500,
    splitFailures: options.splitFailures ?? 0,
    completeMs: options.completeMs ?? 0,
    summaries: { ...options.summaries },
    pulls: [],
    update: updateMockState(options.update),
    pairLink: pairLinkMockState(options.pairLink),
    ...projectsMockState(options),
    ...deviceSessionsMockState(options.deviceSessions),
    ...shellsMockState(options),
    ...tasksMockState(options),
    ...cardsMockState(),
    ...savedSessionsMockState(options),
    ...archiveMockState(options),
    ...backgroundRunsMockState(options),
  };
  if (options.managedInstalls === true) addManagedFixtures(state.settings);
  const rootProjects = options.rootProjects ?? MOCK_ROOT_PROJECTS;
  const projectOfRoot = (rootId: string) => rootProjects[rootId] ?? MOCK_PROJECT_ID;
  const inProject = (projectId: string | undefined, rootId: string) =>
    projectId === undefined || projectOfRoot(rootId) === projectId;
  const projectThreads = (projectId: string | undefined) =>
    state.threads.filter(
      (t) =>
        !isArchivedInTree(state.threads, t) &&
        (projectId === undefined || projectOfRoot(t.rootId) === projectId),
    );
  const latency = options.latencyMs ?? 0;
  const wait = () => (latency > 0 ? delay(latency) : Promise.resolve());
  /** The project of a `"project:<id>"` graph topic key; undefined for a root or every root. */
  const projectOfTopic = (topic: string) =>
    topic.startsWith(PROJECT_TOPIC) ? topic.slice(PROJECT_TOPIC.length) : undefined;
  const review = createReviewMock({
    roots: () => state.roots,
    wait,
    onChanged: (rootId) => pushRootGraph(rootId),
  });
  /** The `reset` patch for one graph topic key; a project topic keeps only its roots' nodes. */
  const graphPatchFor = (topic: string): TreePatchMessage => {
    const rootId = topic === ALL_ROOTS || topic.startsWith(PROJECT_TOPIC) ? undefined : topic;
    const patch = review.withReviews(
      withAsks(
        withRunBadges(
          withApprovals(mockGraphPatch(rootId, Date.now(), state.threads), state.threadViews),
          state.backgroundRuns,
        ),
        state.asks,
      ),
    );
    const projectId = projectOfTopic(topic);
    if (projectId === undefined) return patch;
    const nodes = patch.upsertNodes.filter((n) => inProject(projectId, n.rootId));
    const ids = new Set(nodes.map((n) => n.id));
    const edges = patch.upsertEdges.filter((e) => ids.has(e.source));
    return { ...patch, upsertNodes: nodes, upsertEdges: edges };
  };
  /**
   * The `trees.patch` for one graph topic key: its root, or every root of its project, as a
   * `reset`. Archived roots are listed (the toolbar filters them), as the server's tree list does.
   */
  const treesPatchFor = (topic: string): TreesPatchMessage => {
    const projectId = projectOfTopic(topic);
    const inScope = (rootId: string) =>
      topic === ALL_ROOTS || projectId !== undefined
        ? inProject(projectId, rootId)
        : rootId === topic;
    return {
      type: "trees.patch",
      reset: true,
      upsert: state.roots.filter((root) => inScope(root.id)).map(treeSummaryOf),
      remove: [],
    };
  };
  /** What each thread's header, composer and waiting build message looked like when last sent. */
  const threadSent = new Map<string, string>();
  /**
   * The server pushes `thread.header`, `thread.composer` and the waiting build message's `queued`
   * row after a write. The mock re-derives them from the thread's chat-list row and sends them when
   * they changed since the last send.
   */
  function pushThread(threadId: string) {
    const view = state.threadViews[threadId];
    if (view === undefined) return;
    const row = state.threads.find((t) => t.id === threadId);
    const item = row === undefined ? undefined : withArchivedAncestor(state.threads, row);
    const header = threadHeader(threadId, item);
    const composer = composerOf(view.composer, item);
    const queued = buildQueuedRows(item);
    const signature = JSON.stringify([header, composer, queued]);
    if (threadSent.get(threadId) === signature) return;
    threadSent.set(threadId, signature);
    state.sockets
      .filter((s) => s.subscribed.has(threadId))
      .forEach((s) => {
        s.send({ type: "thread.header", id: threadId, header });
        s.send({ type: "thread.composer", id: threadId, composer });
        s.send({
          type: "thread.rows",
          id: threadId,
          upsert: queued,
          remove: queued.length === 0 ? [BUILD_QUEUED_KEY] : [],
        });
      });
  }
  /**
   * The server pushes a node's new mode or lifecycle to its graph; the mock resends the root, and
   * resets each all-roots or project topic, which hold the same node.
   */
  const pushRootGraph = (rootId: string) => {
    state.threads.filter((t) => t.rootId === rootId).forEach((t) => pushThread(t.id));
    const patch = review.withReviews(
      withAsks(
        withRunBadges(
          withApprovals(mockGraphPatch(rootId, Date.now(), state.threads), state.threadViews),
          state.backgroundRuns,
        ),
        state.asks,
      ),
    );
    state.sockets.forEach((socket) => {
      socket.send(patch);
      socket.graphTopics.forEach((topic) => {
        if (topic === ALL_ROOTS || topic.startsWith(PROJECT_TOPIC))
          socket.send(graphPatchFor(topic));
      });
    });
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

  const fakeReply = async (threadId: string, message: QueuedSend, stepMs: number) => {
    await streamFakeReply({
      views: state.threadViews,
      threadId,
      message,
      stepMs,
      replyText: options.scenario?.replyText?.(threadId),
      broadcast: (frame) =>
        state.sockets.filter((s) => s.subscribed.has(threadId)).forEach((s) => s.send(frame)),
    });
    if (options.scenario?.afterReply === undefined) return;
    options.scenario.afterReply(threadId, state);
    pushNextRows();
    pushProjectsNeedsYou();
  };
  const afterPlanLaunch =
    options.scenario?.afterPlanLaunch === undefined
      ? undefined
      : (plan: PlanView) => {
          options.scenario?.afterPlanLaunch?.(plan, state, {
            rootGraph: pushRootGraph,
            plans: pushPlans,
          });
          pushNextRows();
          pushProjectsNeedsYou();
        };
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

  const tasks = createTasksMock({
    state,
    wait,
    push: (message) =>
      state.sockets
        .filter((s) => s.tasksTopics.has(message.projectId))
        .forEach((s) => s.send(message)),
  });

  // The server derives Archived ahead of every other status; unarchiving derives the old one
  // again. The mock keeps the status it had, keyed by thread, to give it back.
  const statusBeforeArchive = new Map<string, ChatListItem["status"]>();
  const withArchiveStatus = (before: ChatListItem, after: ChatListItem): ChatListItem => {
    if (after.archived === before.archived) return after;
    if (after.archived) {
      statusBeforeArchive.set(after.id, before.status);
      return { ...after, status: { kind: "archived" } };
    }
    const status = statusBeforeArchive.get(after.id) ?? { kind: "idle" };
    statusBeforeArchive.delete(after.id);
    return { ...after, status };
  };

  const treeClose = createTreeCloseMock({
    state,
    wait,
    archive: (thread, archived) => withArchiveStatus(thread, { ...thread, archived }),
    setTaskClosed: tasks.setClosed,
    pushRoots: (rootIds) => rootIds.forEach(pushRootGraph),
  });

  const handlers: AnyHandler[] = [
    // The sync socket (spec §5.5): a subscribe to a thread gets its `thread.snapshot`.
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
        tasksTopics: new Set(),
        send: (message) => client.send(JSON.stringify(message)),
        close: (code, reason) => client.close(code, reason),
      };
      state.sockets.push(socket);
      client.addEventListener("close", () => {
        socket.subscribed.clear();
        socket.graphTopics.clear();
        socket.projectsTopic = false;
        socket.tasksTopics.clear();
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
            socket.send(treesPatchFor(topic));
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
        // Tracker spec FR-R11: a subscribe gets every task of the project as a `reset` patch.
        if (subscription.topic === "tasks") {
          if (type === "subscribe") {
            socket.tasksTopics.add(subscription.projectId);
            socket.send(tasksResetMessage(state, subscription.projectId));
          } else {
            socket.tasksTopics.delete(subscription.projectId);
          }
          return;
        }
        if (type === "unsubscribe") {
          socket.subscribed.delete(subscription.id);
          return;
        }
        // A thread with a list row but no scripted transcript opens empty, like a new chat. So does
        // a project's setup agent (`setupThreadId`), which has no row.
        const knownRow =
          subscription.id.startsWith("setup:") ||
          state.threads.some((thread) => thread.id === subscription.id);
        const view =
          state.threadViews[subscription.id] ??
          (knownRow
            ? (state.threadViews[subscription.id] = threadView({ entries: [] }))
            : undefined);
        if (view === undefined) {
          socket.send({
            type: "error",
            code: "not_found",
            message: "No such thread",
            subscription,
          });
        } else {
          socket.subscribed.add(subscription.id);
          const row = state.threads.find((thread) => thread.id === subscription.id);
          const item = row === undefined ? undefined : withArchivedAncestor(state.threads, row);
          const snapshot = snapshotMessage(subscription.id, view, item);
          threadSent.set(
            subscription.id,
            JSON.stringify([snapshot.header, snapshot.composer, buildQueuedRows(item)]),
          );
          socket.send(snapshot);
          view.toolOutput.forEach((tail) =>
            socket.send({
              type: "thread.toolOutput",
              id: subscription.id,
              callId: tail.callId,
              append: tail.text,
              replace: true,
              droppedLines: tail.droppedLines,
            }),
          );
          socket.send(forksMessage(state, subscription.id));
          socket.send(plansMessage(subscription.id));
          const needsYou = state.needsYou[subscription.id];
          if (needsYou !== undefined) {
            socket.send({ type: "thread.needsYou", id: subscription.id, view: needsYou });
          }
        }
      });
    }),

    http.get("/api/auth/get-session", async () => {
      await wait();
      return HttpResponse.json(state.signedIn ? MOCK_SESSION : null);
    }),

    http.post("/api/auth/tailscale/sign-in", async () => {
      await wait();
      state.tailscaleSignInCalls += 1;
      switch (state.tailscaleSignIn) {
        case "signs-in":
          state.signedIn = true;
          return HttpResponse.json(MOCK_SESSION);
        case "device-signed-out":
          return HttpResponse.json(
            { code: "TAILSCALE_DEVICE_SIGNED_OUT", message: "This device was signed out" },
            { status: 403 },
          );
        case "refused":
          return HttpResponse.json(
            { code: "TAILSCALE_SIGN_IN_REFUSED", message: "Not available" },
            { status: 403 },
          );
        default: {
          const _exhaustive: never = state.tailscaleSignIn;
          return _exhaustive;
        }
      }
    }),

    http.get("/api/auth/pin/status", async () => {
      await wait();
      return state.pin === undefined
        ? HttpResponse.json({ code: "PIN_NOT_LOCAL", message: "Not this machine" }, { status: 403 })
        : HttpResponse.json({
            set: state.pin !== null,
            command: options.canopyCommand ?? "bun canopy",
          });
    }),

    http.post("/api/auth/pin/sign-in", async ({ request }) => {
      await wait();
      const { pin } = PinBodySchema.parse(await request.json());
      if (pin !== state.pin) {
        return HttpResponse.json(
          { code: "PIN_WRONG", message: "Wrong PIN", retryAfterSeconds: 0 },
          { status: 403 },
        );
      }
      state.signedIn = true;
      return HttpResponse.json({ ok: true });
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
      if (!state.signedIn) {
        return mockError({
          status: 401,
          code: "unauthorized",
          message: "Sign in by pairing this device.",
        });
      }
      return undefined;
    }),

    mockContractRoute("listTrees", async ({ query }) => {
      await wait();
      const trees = state.roots
        .filter((root) => inProject(query.projectId, root.id))
        .map((root) => {
          // The root's HEAD carries the archive flag, as on the server.
          const head = state.threads.find((t) => t.id === root.id);
          const { archived: _stale, ...rest } = root;
          return {
            ...rest,
            projectId: root.projectId ?? projectOfRoot(root.id),
            ...(head?.archived === true ? { archived: true as const } : {}),
            ...(head?.closed === undefined ? {} : { closed: head.closed }),
          };
        })
        .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt)
        .map(treeSummaryOf);
      return { trees };
    }),

    mockContractRoute("rerunGate", async () => ({ result: "pass" })),

    // U1: the gate line's log. Mock threads never run a gate, so one canned failure stands in.
    mockContractRoute("gateLog", async () => {
      await wait();
      return {
        entries: [
          { command: "test", exitCode: 1, log: "FAIL src/app.test.ts\n  expected 2, got 3" },
        ],
      };
    }),
    mockContractRoute("listChats", async ({ query }) => {
      await wait();
      const chats = mockChatRows({
        threads: state.threads,
        rootId: query.rootId,
        archived: query.archived,
      }).filter((row) => inProject(query.projectId, row.rootId));
      return { chats };
    }),

    mockContractRoute(
      "createTree",
      async ({ body }) => {
        await wait();
        state.createRootRequestIds.push(body.requestId);
        state.createRootRequests.push(body);
        if (body.repoPath.includes("not-a-repo")) {
          return mockError({
            status: 400,
            code: "repo_invalid",
            message: `${body.repoPath} is not a git repository.`,
          });
        }
        const now = Date.now();
        const id = `root-${state.roots.length + 1}-${now}`;
        const projectId = body.projectId ?? projectOfRoot(id);
        // Tracker FR-R9: the HEAD takes an existing task before anything is created, so a task
        // another thread holds refuses the whole request (`task_taken`) and leaves no root.
        const existing =
          body.task?.from === "existing" ? tasks.take(body.task.taskId, id, projectId) : undefined;
        if (existing instanceof Refusal) return mockError(existing.error);
        // Tracker FR-G1: on a new task, the server creates the root without one and the first turn
        // files and takes it (`file_task` with `take: true`). The mock does that turn at once:
        // a task of the picked kind (Auto: `question`) from the first message.
        const filed =
          body.task?.from === "new" && body.message !== undefined
            ? tasks.take(
                tasks.file({
                  projectId,
                  text: body.message,
                  kind: body.task.kind === "auto" ? "question" : body.task.kind,
                  filedBy: { kind: "thread", threadId: id },
                }).id,
                id,
              )
            : undefined;
        const taken = filed instanceof Refusal ? undefined : (existing ?? filed);
        // The server titles an untitled root from the first message's first line, or the task.
        const title =
          body.title ??
          (body.message === undefined
            ? taken?.task.title
            : body.message.trim().split("\n", 1)[0]) ??
          "";
        const root: RootSummary = {
          id,
          title,
          repo: {
            path: body.repoPath,
            baseBranch: body.baseBranch ?? "main",
            baseSha: "0000000",
          },
          baseShortSha: "0000000",
          createdAt: now,
          lastActivityAt: now,
          threadCount: 1,
          statusCounts: { [body.message ? "discussing" : "idle"]: 1 },
        };
        state.roots.push(root);
        const level = ThinkingLevelSchema.safeParse(body.settings?.thinkingLevel).data;
        state.threads.push({
          id,
          rootId: id,
          parentId: null,
          kind: "head",
          title,
          mode: "discuss",
          lifecycle: "active",
          archived: false,
          messageCount: body.message ? 1 : 0,
          status: body.message ? { kind: "discussing" } : { kind: "idle" },
          dependsOn: [],
          pulledFrom: [],
          // The picked model and thinking level are the HEAD's own settings, as on the server.
          settings: {
            ...defaultRunSettingsView(),
            ...(body.settings?.model === undefined ? {} : { model: body.settings.model }),
            // The contract's level is a harness-named string; the mock's view holds the old enum.
            ...(level === undefined ? {} : { thinkingLevel: level }),
          },
          lastActivityAt: now,
          ...(taken === undefined ? {} : { taskId: taken.task.id }),
        });
        // The HEAD's transcript, so the opened chat shows the first message.
        state.threadViews[id] = threadView({
          entries: body.message ? [userEntry(1, body.message, body.images ?? [])] : [],
        });
        return { tree: treeSummaryOf(root) };
      },
      { status: 201 },
    ),

    mockContractRoute("sendMessage", async ({ body, params }) => {
      await wait();
      state.sentMessages.push({ ...body, threadId: String(params.id) });
      if (state.failSends) {
        return mockError({
          status: 500,
          code: "internal",
          message: "The model provider is unavailable.",
        });
      }
      if (body.whenBusy === "interrupt") interruptMockRun(state, String(params.id));
      // W5.1/W5.2 like the server: the first send activates a draft, unless it waits on a sibling.
      const index = state.threads.findIndex((thread) => thread.id === String(params.id));
      const target = state.threads[index];
      if (target?.lifecycle === "draft") {
        if (target.status.kind === "waiting_on_sibling" && body.startAnyway !== true) {
          return mockError({
            status: 409,
            code: "waiting_on_sibling",
            message: "1 dependency isn't Done",
          });
        }
        state.threads[index] = { ...target, lifecycle: "active", status: { kind: "idle" } };
      }
      // A send with `mode` switches the thread to it (§12.4), like the server.
      const sent = state.threads[index];
      if (sent !== undefined && body.mode !== undefined) {
        state.threads[index] = { ...sent, mode: body.mode };
      }
      const queued = state.threads[index];
      if (queued !== undefined && waitsInQueue(queued, body)) {
        // W7.2: it waits for a worktree; the list row carries the message until the run starts.
        enqueueBuild(state, index, body);
        pushRootGraph(queued.rootId);
        if (options.buildQueueMs !== undefined) {
          setTimeout(() => startBuild(queued.id), options.buildQueueMs);
        }
        return { ok: true };
      }
      const after = state.threads[index];
      if (after !== undefined && after !== target) pushRootGraph(after.rootId);
      if (options.fakeReplies !== undefined) {
        // The reply streams after the response. A failure in this dev mock is a bug: it surfaces as an
        // unhandled rejection in the console, which is what we want, so there is nothing to catch.
        void fakeReply(String(params.id), body, options.fakeReplies.stepMs);
      }
      return { ok: true };
    }),

    // W11.2 Start on a Ready row: the brief goes out as the first message, like auto-start.
    mockContractRoute("startThread", async ({ body, params }) => {
      await wait();
      const threadId = String(params.id);
      state.starts.push({ threadId, requestId: body.requestId });
      const index = state.threads.findIndex((thread) => thread.id === threadId);
      const target = state.threads[index];
      if (target === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such thread." });
      }
      if (target.status.kind !== "ready") {
        return mockError({ status: 409, code: "conflict", message: "The thread isn't Ready." });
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
      return { ok: true };
    }),

    mockContractRoute("abort", async ({ body, params }) => {
      await wait();
      const threadId = String(params.id);
      state.aborts.push({ threadId, requestId: body.requestId });
      // On a queued thread, abort cancels the queue item and its waiting message (W7.2).
      if (cancelQueuedBuild(state, threadId)) {
        const rootId = state.threads.find((t) => t.id === threadId)?.rootId;
        if (rootId !== undefined) pushRootGraph(rootId);
      }
      return { ok: true };
    }),

    mockContractRoute("compact", async ({ params }) => {
      await wait();
      state.compacts.push(String(params.id));
      return { ok: true };
    }),
    mockContractRoute("threadCommands", async () => {
      await wait();
      return {
        commands: [
          { source: "extension", name: "plan", description: "Plan with four models" },
          { source: "skill", name: "skill:tdd", description: "Fix a bug test-first" },
        ],
      };
    }),
    // Retry continues a failed turn: the thread is discussing again (§Error handling).
    mockContractRoute("retry", async ({ body, params }) => {
      await wait();
      const threadId = String(params.id);
      state.retries.push({ threadId, requestId: body.requestId });
      const index = state.threads.findIndex((thread) => thread.id === threadId);
      const target = state.threads[index];
      if (target === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such thread." });
      }
      if (target.status.kind !== "failed") {
        return mockError({ status: 409, code: "conflict", message: "The thread hasn't failed." });
      }
      state.threads[index] = {
        ...target,
        status: { kind: "discussing" },
        lastActivityAt: Date.now(),
      };
      pushRootGraph(target.rootId);
      return { ok: true };
    }),

    mockContractRoute("patchThread", async ({ body, params }) => {
      await wait();
      const threadId = String(params.id);
      const current = state.threads.find((t) => t.id === threadId);
      if (current === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such thread" });
      }
      if (body.dependsOn !== undefined) {
        const rejected = dependsOnRejection(state.threads, threadId, body.dependsOn);
        if (rejected !== null) return mockError({ status: 400, ...rejected });
      }
      // A closed tree's root unarchives only through Reopen, as on the server.
      if (
        body.archived === false &&
        current.closed !== undefined &&
        current.id === current.closed.rootId
      ) {
        return mockError({
          status: 409,
          code: "conflict",
          message: `"${current.title}" is closed. Reopen it first.`,
        });
      }
      state.patches.push({ ...body, threadId });
      const updated = withArchiveStatus(current, patchThread(current, body));
      state.threads = state.threads.map((t) => (t.id === threadId ? updated : t));
      if (body.dependsOn !== undefined) {
        const patch = dependsOnGraphPatch(state.threads, updated);
        state.sockets.forEach((socket) => socket.send(patch));
      }
      // The server diffs its graph after every write, so a rename reaches the graph topic too.
      if (
        updated.mode !== current.mode ||
        body.tags !== undefined ||
        body.title !== undefined ||
        updated.archived !== current.archived
      ) {
        pushRootGraph(updated.rootId);
      }
      // The server pushes the header and the composer's settings after every write.
      pushThread(updated.id);
      return { thread: chatRowOf(updated) };
    }),

    // Accept or dismiss a suggested tag (FR-11a).
    ...tagHandlers({
      state,
      wait,
      onChanged: (thread) => pushRootGraph(thread.rootId),
    }),

    mockContractRoute("listModels", async () => {
      await wait();
      return state.models;
    }),

    mockContractRoute("listBranches", async () => {
      await wait();
      return state.branches;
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
      broadcast: (threadId, frame) =>
        state.sockets.filter((s) => s.subscribed.has(threadId)).forEach((s) => s.send(frame)),
      onPulled: (threadId) => {
        state.sockets
          .filter((s) => s.subscribed.has(threadId))
          .forEach((s) => s.send(forksMessage(state, threadId)));
        // `pulledFrom` is on the thread's header.
        pushThread(threadId);
      },
    }),

    // Plan Launch, Save, Discard and Restore (W12).
    ...plansHandlers({
      threadPlans: state.threadPlans,
      wait,
      pushPlans,
      afterLaunch: afterPlanLaunch,
    }),
    // Allow or Deny on an outside-read request card.
    ...outsideReadHandlers({
      calls: state.outsideReads,
      views: state.threadViews,
      wait,
      broadcast: (threadId, frame) =>
        state.sockets.filter((s) => s.subscribed.has(threadId)).forEach((s) => s.send(frame)),
    }),
    // Approve or Deny on a tool call waiting for approval.
    ...approvalHandlers({
      calls: state.approvalCalls,
      views: state.threadViews,
      wait,
      pushCards: (message) =>
        state.sockets.filter((s) => s.subscribed.has(message.id)).forEach((s) => s.send(message)),
      onDecided: (threadId) => {
        const rootId = state.threads.find((t) => t.id === threadId)?.rootId;
        if (rootId !== undefined) pushRootGraph(rootId);
      },
    }),
    // An answer box on an open ask between nodes (C5b).
    ...askHandlers({
      calls: state.askCalls,
      asks: state.asks,
      wait,
      answerForUser: ({ askId, answer, threadId }) => {
        const views = withAskAnswered(state.needsYou, {
          askId,
          answer,
          from: threadId,
          at: Date.now(),
        });
        if (views === undefined) return false;
        state.needsYou = views;
        for (const [id, view] of Object.entries(views)) {
          state.sockets
            .filter((s) => s.subscribed.has(id))
            .forEach((s) => s.send({ type: "thread.needsYou", id, view }));
        }
        return true;
      },
      onAnswered: (threadId) => {
        const rootId = state.threads.find((t) => t.id === threadId)?.rootId;
        if (rootId !== undefined) pushRootGraph(rootId);
      },
    }),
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
    ...projectSetupHandlers({
      state: state.settings,
      reply: (threadId, message, answer) => {
        state.threadViews[threadId] ??= threadView({ entries: [] });
        void streamFakeReply({
          views: state.threadViews,
          threadId,
          message,
          ...answer,
          stepMs: options.fakeReplies?.stepMs ?? 0,
          broadcast: (frame) =>
            state.sockets.filter((s) => s.subscribed.has(threadId)).forEach((s) => s.send(frame)),
        });
      },
      stop: (threadId) => {
        const view = state.threadViews[threadId];
        if (view === undefined) return;
        const composer = { ...view.composer, running: false };
        const rows = view.rows.filter((row) => row.key !== "live");
        state.threadViews[threadId] = { ...view, rows, composer };
        for (const socket of state.sockets.filter((s) => s.subscribed.has(threadId))) {
          socket.send({ type: "thread.rows", id: threadId, upsert: [], remove: ["live"] });
          socket.send({ type: "thread.composer", id: threadId, composer });
        }
      },
    }),
    ...deviceSessionsHandlers({ state, signedIn: () => state.signedIn, wait }),
    ...shellsHandlers({
      state,
      socketOrigin: mockOrigin.replace(/^http/, "ws"),
      mayOpen: () => state.thisDevice.shells,
      folderOf: (threadId) =>
        threadId === undefined
          ? "/Users/you/pi-canopy"
          : `/Users/you/.pi-canopy/worktrees/${threadId}`,
    }),
    ...pairLinkHandlers({ state: state.pairLink, wait }),
    ...archiveHandlers({ state, wait }),
    ...backgroundRunsHandlers({ state, wait }),
    ...savedSessionsHandlers({ state, wait }),
    ...cardsHandlers({
      state,
      wait,
      pushCards: (message) =>
        state.sockets.filter((s) => s.subscribed.has(message.id)).forEach((s) => s.send(message)),
    }),
    // The update swaps the release `/api/status` reports, as the restarted server would.
    ...updateHandlers({
      state: state.update,
      onSwap: (sha) => {
        state.status = { ...state.status, release: { sha, builtAt: new Date().toISOString() } };
      },
    }),
    ...startedSessionsHandlers({ state, wait, pushThread }),
    ...featureRootsHandlers({ state, wait, onChanged: pushRootGraph }),
    ...installsAddHandlers(
      createInstallsAddMockState({ onSkill: (skill) => state.settings.skills.push(skill) }),
    ),
    ...installsManageHandlers(createInstallsManageMockState(state.settings)),
    // Tracker tasks (tracker spec FR-T*, FR-A5, FR-R10).
    ...tasks.handlers,
    ...treeClose.handlers,
    ...threadStatsHandlers({ threads: () => state.threads, wait }),
    ...previewsHandlers({
      threads: () => state.threads,
      entriesOf: (thread) =>
        state.settings.projectSettings.get(thread.projectId ?? projectOfRoot(thread.rootId))
          ?.previews ?? [],
      wait,
    }),
    ...diffHandlers({ threads: () => state.threads, wait }),
    ...changesHandlers({ threads: () => state.threads, reviewOf: review.viewOf, wait }),
    ...review.handlers,
  ];

  return {
    handlers,
    state,
    startQueuedBuild: startBuild,
    pushNextRows,
    pushPlans,
    pushProjectsNeedsYou,
    pushThread,
    takeTask: tasks.take,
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
