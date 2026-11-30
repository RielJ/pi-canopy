import type { ChatListItem, PlanView, RootSummary } from "@pi-canopy/shared/api/views";
import type { ProjectView } from "@pi-canopy/shared/projects/project";
import type { Task } from "@pi-canopy/shared/tasks/task";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import type { MockForkGroup } from "./fork-mock";
import type { MockApi, MockApiOptions, MockScenario } from "./handlers";
import {
  improveMockState,
  improveRootIdFor,
  improveRootSummary,
  improveThread,
} from "./improve-mock";
import { pendingPlan, planBranch } from "./plans-mock";
import {
  assistantEntry,
  assistantMessage,
  nodeMessageEntry,
  threadView,
  toolResultEntry,
  userEntry,
} from "./thread-fixtures";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const REPO = {
  path: "/Users/rielj/personal/projects/kakemono",
  baseBranch: "main",
  baseSha: "4f9a8c2",
} as const;

export const DEMO_PROJECT_ID = "p-kakemono";
export const DEMO_DRIVER_ID = "kakemono-grow-driver";
export const DEMO_ROOT_ID = "kakemono-source-reliability";
export const DEMO_PLAN_ID = "kakemono-source-plan";
export const DEMO_ENTRY_PATH = `/p/${DEMO_PROJECT_ID}/improve/t/${DEMO_DRIVER_ID}`;

const branchId = (key: string) => `${DEMO_PLAN_ID}-${key}`;

export const DEMO_THREAD_IDS = {
  contract: branchId("contract"),
  adapters: branchId("adapters"),
  display: branchId("display"),
  scheduler: branchId("scheduler"),
  fallback: branchId("fallback"),
  menu: branchId("menu"),
} as const;

const PLAN_CALL_ID = "kakemono-plan-call";
const ASK_CALL_ID = "kakemono-display-question";

const DISPLAY_QUESTIONS = [
  {
    question: "How should wallpaper rotation behave with multiple displays?",
    header: "Rotation",
    options: [
      {
        label: "Independent per display",
        description: "Each display keeps its own source queue and refresh timer.",
      },
      {
        label: "One shared wallpaper",
        description: "Every display advances to the same image together.",
      },
      {
        label: "Keep current behavior",
        description: "Preserve the existing primary-display-led rotation.",
      },
    ],
    multiSelect: false,
  },
  {
    question: "Where should source fallback policy live?",
    header: "Fallback",
    options: [
      {
        label: "Source health layer",
        description: "One policy handles retries and fallback for every adapter.",
      },
      {
        label: "Inside each adapter",
        description: "Each source decides its own retry and fallback behavior.",
      },
    ],
    multiSelect: false,
  },
] as const;

function project(now: number): ProjectView {
  return {
    id: DEMO_PROJECT_ID,
    path: REPO.path,
    name: "Kakemono",
    baseBranch: REPO.baseBranch,
    createdAt: now - 90 * DAY,
    lastUsedAt: now,
    branch: REPO.baseBranch,
    shortSha: REPO.baseSha,
    needsYou: 0,
    pathMissing: false,
  };
}

function featureNode(
  fields: Pick<ChatListItem, "id" | "parentId" | "title" | "status"> & Partial<ChatListItem>,
): ChatListItem {
  return {
    rootId: DEMO_ROOT_ID,
    kind: fields.parentId === null ? "head" : "side_quest",
    mode: "build",
    lifecycle: "active",
    archived: false,
    messageCount: 2,
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: Date.now(),
    ...fields,
  };
}

function featureTree(now: number) {
  const threads: ChatListItem[] = [
    featureNode({
      id: DEMO_ROOT_ID,
      parentId: null,
      title: "Harden Kakemono source rotation",
      status: { kind: "waiting", settled: 2, total: 6 },
      messageCount: 3,
      lastActivityAt: now,
    }),
    featureNode({
      id: DEMO_THREAD_IDS.contract,
      parentId: DEMO_ROOT_ID,
      title: "Lock the source contract",
      status: { kind: "done" },
      lifecycle: "completed",
      messageCount: 4,
      lastActivityAt: now - 7 * 60_000,
    }),
    featureNode({
      id: DEMO_THREAD_IDS.adapters,
      parentId: DEMO_THREAD_IDS.contract,
      title: "Unify source adapters",
      status: { kind: "done" },
      lifecycle: "completed",
      dependsOn: [DEMO_THREAD_IDS.contract],
      messageCount: 5,
      lastActivityAt: now - 5 * 60_000,
    }),
    featureNode({
      id: DEMO_THREAD_IDS.display,
      parentId: DEMO_THREAD_IDS.adapters,
      title: "Route wallpapers per display",
      status: { kind: "needs_you", cause: "ask_user" },
      dependsOn: [DEMO_THREAD_IDS.adapters],
      messageCount: 4,
      lastActivityAt: now - 2 * 60_000,
    }),
    featureNode({
      id: DEMO_THREAD_IDS.scheduler,
      parentId: DEMO_THREAD_IDS.display,
      title: "Move refresh ownership into the scheduler",
      status: { kind: "waiting_on_sibling" },
      lifecycle: "draft",
      dependsOn: [DEMO_THREAD_IDS.display],
      messageCount: 2,
      lastActivityAt: now - 90_000,
    }),
    featureNode({
      id: DEMO_THREAD_IDS.fallback,
      parentId: DEMO_THREAD_IDS.scheduler,
      title: "Exercise retries and source fallback",
      status: { kind: "waiting_on_sibling" },
      lifecycle: "draft",
      dependsOn: [DEMO_THREAD_IDS.scheduler],
      messageCount: 1,
      lastActivityAt: now - 60_000,
    }),
    featureNode({
      id: DEMO_THREAD_IDS.menu,
      parentId: DEMO_THREAD_IDS.adapters,
      title: "Clarify source health in the menu",
      status: { kind: "checking" },
      dependsOn: [DEMO_THREAD_IDS.adapters],
      messageCount: 3,
      lastActivityAt: now - 30_000,
    }),
  ];

  const root: RootSummary = {
    id: DEMO_ROOT_ID,
    title: "Harden Kakemono source rotation",
    projectId: DEMO_PROJECT_ID,
    repo: REPO,
    baseShortSha: REPO.baseSha,
    createdAt: now - 8 * 60_000,
    lastActivityAt: now,
    threadCount: threads.length,
    statusCounts: {
      waiting: 1,
      done: 2,
      needs_you: 1,
      waiting_on_sibling: 2,
      checking: 1,
    },
  };

  const threadViews: Record<string, unknown> = {
    [DEMO_ROOT_ID]: threadView({
      entries: [
        userEntry(1, "Coordinate the source reliability work and keep the branches narrow."),
        assistantEntry(
          2,
          assistantMessage({
            content: [
              {
                type: "text",
                text: "Two contracts are settled. One branch needs your decision before the scheduler and fallback tests can continue.",
              },
            ],
          }),
        ),
      ],
    }),
    [DEMO_THREAD_IDS.contract]: threadView({
      entries: [
        userEntry(1, "Define one source result and health contract for every wallpaper provider."),
        assistantEntry(
          2,
          assistantMessage({
            content: [
              {
                type: "text",
                text: "Done. Sources now return a common image result and typed health state. I sent the contract to the adapter node.",
              },
            ],
          }),
        ),
      ],
    }),
    [DEMO_THREAD_IDS.adapters]: threadView({
      entries: [
        userEntry(1, "Move Unsplash, APOD, and local folders behind the common source contract."),
        nodeMessageEntry(2, {
          fromThreadId: DEMO_THREAD_IDS.contract,
          title: "Lock the source contract",
          summary:
            "Use SourceResult for images and SourceHealth for retry state. Keep provider-specific errors inside adapters.",
        }),
        assistantEntry(
          3,
          assistantMessage({
            content: [
              {
                type: "text",
                text: "Adapters now share the contract. I sent display ownership constraints to the routing node.",
              },
            ],
          }),
        ),
      ],
    }),
    [DEMO_THREAD_IDS.display]: threadView({
      entries: [
        userEntry(1, "Make rotation correct when Kakemono spans more than one display."),
        nodeMessageEntry(2, {
          fromThreadId: DEMO_THREAD_IDS.adapters,
          title: "Unify source adapters",
          summary:
            "Adapters are stateless now. The routing layer must own display queues and tell the scheduler which queue advanced.",
        }),
        assistantEntry(
          3,
          assistantMessage({
            stopReason: "toolUse",
            content: [
              {
                type: "text",
                text: "The adapter contract is clear. Two product choices determine the routing shape.",
              },
              {
                type: "toolCall",
                id: ASK_CALL_ID,
                name: "ask_user_question",
                arguments: { questions: DISPLAY_QUESTIONS },
              },
            ],
          }),
        ),
        toolResultEntry(4, {
          toolCallId: ASK_CALL_ID,
          toolName: "ask_user_question",
          text: "The user sees your question. Stop here and do not answer it yourself.",
          details: { questions: DISPLAY_QUESTIONS },
        }),
      ],
    }),
    [DEMO_THREAD_IDS.scheduler]: schedulerView(false),
    [DEMO_THREAD_IDS.fallback]: threadView({
      entries: [
        userEntry(1, "Cover source timeouts, retries, and fallback without network calls."),
        assistantEntry(
          2,
          assistantMessage({
            content: [
              {
                type: "text",
                text: "Waiting for the scheduler contract. Fixtures are ready; all tests stay local and deterministic.",
              },
            ],
          }),
        ),
      ],
    }),
    [DEMO_THREAD_IDS.menu]: threadView({
      entries: [
        userEntry(1, "Show source health and the next refresh in the menu without adding clutter."),
        assistantEntry(
          2,
          assistantMessage({
            content: [
              {
                type: "text",
                text: "Labels are implemented. Running the focused UI checks now.",
              },
            ],
          }),
        ),
      ],
    }),
  };

  const parents = new Map<string, string[]>();
  threads.forEach((thread) => {
    if (thread.parentId === null) return;
    parents.set(thread.parentId, [...(parents.get(thread.parentId) ?? []), thread.id]);
  });
  const forkGroups: MockForkGroup[] = [...parents].map(([parentId, branchIds]) => ({
    id: `demo-group-${parentId}`,
    parentId,
    anchorEntryId: "2",
    state: "open",
    branchIds,
  }));

  return { root, threads, threadViews, forkGroups };
}

function schedulerView(answered: boolean) {
  return threadView({
    entries: [
      userEntry(1, "Move timer ownership out of views and into one refresh scheduler."),
      ...(answered
        ? [
            nodeMessageEntry(2, {
              fromThreadId: DEMO_THREAD_IDS.display,
              title: "Route wallpapers per display",
              summary:
                "Use independent per-display queues. SourceHealth owns fallback; the scheduler only advances healthy queues.",
            }),
            assistantEntry(
              3,
              assistantMessage({
                content: [
                  {
                    type: "text",
                    text: "Contract received from the display node. Scheduler work is running with one timer per display.",
                  },
                ],
              }),
            ),
          ]
        : [
            assistantEntry(
              2,
              assistantMessage({
                content: [
                  {
                    type: "text",
                    text: "Waiting for the display node to choose queue and fallback ownership.",
                  },
                ],
              }),
            ),
          ]),
    ],
  });
}

function demoPlan(): PlanView {
  return pendingPlan({
    id: DEMO_PLAN_ID,
    threadId: DEMO_DRIVER_ID,
    toolCallId: PLAN_CALL_ID,
    branches: [
      planBranch({
        key: "contract",
        title: "Lock the source contract",
        brief: "Define shared image results, health states, and adapter errors.",
        owns: ["Kakemono/Models/SourceResult.swift", "Kakemono/Models/SourceHealth.swift"],
        tags: ["core"],
      }),
      planBranch({
        key: "adapters",
        title: "Unify source adapters",
        brief: "Move each provider behind the shared contract.",
        parent: { kind: "branch", key: "contract" },
        dependsOn: [{ kind: "branch", key: "contract" }],
        owns: ["Kakemono/Sources"],
        tags: ["sources"],
      }),
      planBranch({
        key: "display",
        title: "Route wallpapers per display",
        brief: "Make queue ownership explicit for multi-display rotation.",
        parent: { kind: "branch", key: "adapters" },
        dependsOn: [{ kind: "branch", key: "adapters" }],
        owns: ["Kakemono/Wallpaper/DisplayRouter.swift"],
        tags: ["display"],
      }),
      planBranch({
        key: "scheduler",
        title: "Move refresh ownership into the scheduler",
        brief: "Use the display decision to run one deterministic refresh loop.",
        parent: { kind: "branch", key: "display" },
        dependsOn: [{ kind: "branch", key: "display" }],
        owns: ["Kakemono/Wallpaper/RefreshScheduler.swift"],
        tags: ["scheduler"],
      }),
      planBranch({
        key: "fallback",
        title: "Exercise retries and source fallback",
        brief: "Cover timeouts, retries, and fallback with local fixtures only.",
        parent: { kind: "branch", key: "scheduler" },
        dependsOn: [{ kind: "branch", key: "scheduler" }],
        owns: ["KakemonoTests/SourceFallbackTests.swift"],
        tags: ["tests"],
      }),
      planBranch({
        key: "menu",
        title: "Clarify source health in the menu",
        brief: "Show health and next refresh without adding visual noise.",
        parent: { kind: "branch", key: "adapters" },
        dependsOn: [{ kind: "branch", key: "adapters" }],
        owns: ["Kakemono/Menu"],
        tags: ["ui"],
      }),
    ],
  });
}

function driverTranscript(plan: PlanView) {
  return threadView({
    entries: [
      userEntry(
        1,
        "Improve Kakemono's wallpaper source pipeline. Rotation should stay reliable across displays and recover cleanly when a source fails.",
      ),
      assistantEntry(
        2,
        assistantMessage({
          stopReason: "toolUse",
          content: [
            {
              type: "text",
              text: "I mapped the source, display, and refresh boundaries. This tree keeps ownership narrow and puts every waiter beneath the node it needs.",
            },
            {
              type: "toolCall",
              id: plan.toolCallId,
              name: PROPOSE_THREADS_TOOL_NAME,
              arguments: { branches: plan.branches },
            },
          ],
        }),
      ),
      toolResultEntry(3, {
        toolCallId: plan.toolCallId,
        toolName: PROPOSE_THREADS_TOOL_NAME,
        text: "Plan proposed. The user reviews it before any thread starts.",
      }),
    ],
  });
}

function historicalRoot(
  now: number,
  id: string,
  title: string,
  age: number,
): { root: RootSummary; thread: ChatListItem; view: unknown } {
  const root: RootSummary = {
    id,
    title,
    projectId: DEMO_PROJECT_ID,
    repo: REPO,
    baseShortSha: REPO.baseSha,
    createdAt: now - age,
    lastActivityAt: now - age + HOUR,
    threadCount: 1,
    statusCounts: { merged: 1 },
  };
  return {
    root,
    thread: featureNode({
      id,
      rootId: id,
      parentId: null,
      title,
      status: { kind: "merged" },
      lifecycle: "completed",
      archived: true,
      lastActivityAt: root.lastActivityAt,
    }),
    view: threadView({
      entries: [
        userEntry(1, title),
        assistantEntry(
          2,
          assistantMessage({ content: [{ type: "text", text: "Merged into main." }] }),
        ),
      ],
    }),
  };
}

function tasks(now: number): Task[] {
  const task = (item: Pick<Task, "id" | "slug" | "title" | "kind"> & Partial<Task>): Task => ({
    projectId: DEMO_PROJECT_ID,
    body: "",
    tags: [],
    blockedBy: [],
    takenBy: null,
    threads: [],
    closed: null,
    filedBy: { kind: "user" },
    createdAt: now - DAY,
    updatedAt: now - DAY,
    ...item,
  });
  return [
    task({
      id: "kakemono-task-source-logging",
      slug: "source-health-logging",
      title: "Add structured logging for source health changes",
      kind: "feature",
      tags: ["sources", "diagnostics"],
    }),
    task({
      id: "kakemono-task-pause-display",
      slug: "pause-one-display",
      title: "Pause wallpaper rotation on one display",
      kind: "feature",
      blockedBy: ["kakemono-task-source-logging"],
      tags: ["display"],
    }),
    task({
      id: "kakemono-task-apod-timezone",
      slug: "apod-timezone-rollover",
      title: "APOD changes a day early near UTC rollover",
      kind: "bug",
      threads: ["kakemono-history-apod"],
      closed: "done",
      updatedAt: now - 4 * DAY,
      tags: ["apod"],
    }),
  ];
}

function replaceThread(
  state: MockApi["state"],
  id: string,
  update: (thread: ChatListItem) => ChatListItem,
) {
  const index = state.threads.findIndex((thread) => thread.id === id);
  const thread = state.threads[index];
  if (thread !== undefined) state.threads[index] = update(thread);
}

function scenario(tree: ReturnType<typeof featureTree>): MockScenario {
  return {
    replyText: (threadId) =>
      threadId === DEMO_THREAD_IDS.display
        ? "Decision recorded. I kept rotation independent per display, centralized fallback in SourceHealth, and sent that contract to the scheduler node."
        : undefined,
    afterPlanLaunch: (plan, state) => {
      if (plan.id !== DEMO_PLAN_ID || state.roots.some((root) => root.id === DEMO_ROOT_ID)) return;
      state.roots.unshift(tree.root);
      state.threads.push(...tree.threads);
      Object.assign(state.threadViews, tree.threadViews);
      state.forkGroups.push(...tree.forkGroups);
      replaceThread(state, DEMO_DRIVER_ID, (thread) => ({
        ...thread,
        status: { kind: "building" },
        driver: {
          waves: 1,
          autoWake: true,
          featureRootId: DEMO_ROOT_ID,
          progress: { done: 2, total: 6, needsYou: 1 },
        },
      }));
    },
    afterReply: (threadId, state) => {
      if (threadId !== DEMO_THREAD_IDS.display) return;
      replaceThread(state, DEMO_THREAD_IDS.display, (thread) => ({
        ...thread,
        status: { kind: "done" },
        lifecycle: "completed",
        messageCount: thread.messageCount + 2,
      }));
      replaceThread(state, DEMO_THREAD_IDS.scheduler, (thread) => ({
        ...thread,
        status: { kind: "building" },
        lifecycle: "active",
        messageCount: 3,
      }));
      replaceThread(state, DEMO_DRIVER_ID, (thread) => ({
        ...thread,
        driver:
          thread.driver === undefined
            ? undefined
            : { ...thread.driver, progress: { done: 3, total: 6, needsYou: 0 } },
      }));
      const root = state.roots.find((candidate) => candidate.id === DEMO_ROOT_ID);
      if (root !== undefined) {
        root.statusCounts = {
          waiting: 1,
          done: 3,
          building: 1,
          waiting_on_sibling: 1,
          checking: 1,
        };
        root.lastActivityAt = Date.now();
      }
      state.threadViews[DEMO_THREAD_IDS.scheduler] = schedulerView(true);
    },
  };
}

/** Public demo data and deterministic mock-model effects. No provider or network call is used. */
export function kakemonoDemo(now: number): MockApiOptions {
  const plan = demoPlan();
  const tree = featureTree(now);
  const improveId = improveRootIdFor(DEMO_PROJECT_ID);
  const improveRoot: RootSummary = {
    ...improveRootSummary(DEMO_PROJECT_ID, now),
    repo: REPO,
    baseShortSha: REPO.baseSha,
    threadCount: 2,
    statusCounts: { idle: 2 },
  };
  const improveHead = improveThread({
    id: improveId,
    rootId: improveId,
    title: "Grow",
    mode: "build",
    status: { kind: "idle" },
    lastActivityAt: now,
  });
  const driver = improveThread({
    id: DEMO_DRIVER_ID,
    rootId: improveId,
    title: "Harden Kakemono source rotation",
    mode: "build",
    status: { kind: "idle" },
    messageCount: 3,
    lastActivityAt: now,
  });
  const apod = historicalRoot(now, "kakemono-history-apod", "Fix APOD day rollover", 12 * DAY);
  const cache = historicalRoot(
    now,
    "kakemono-history-cache",
    "Cache thumbnails between launches",
    24 * DAY,
  );
  const rootProjects: Record<string, string> = {
    [improveId]: DEMO_PROJECT_ID,
    [DEMO_ROOT_ID]: DEMO_PROJECT_ID,
    [apod.root.id]: DEMO_PROJECT_ID,
    [cache.root.id]: DEMO_PROJECT_ID,
  };

  return {
    projects: [project(now)],
    rootProjects,
    roots: [improveRoot, apod.root, cache.root],
    threads: [improveHead, driver, apod.thread, cache.thread],
    threadViews: {
      [improveId]: threadView({ entries: [] }),
      [DEMO_DRIVER_ID]: driverTranscript(plan),
      [apod.thread.id]: apod.view,
      [cache.thread.id]: cache.view,
    },
    threadPlans: { [DEMO_DRIVER_ID]: [plan] },
    forkGroups: [],
    summaries: {},
    tasks: tasks(now),
    improve: improveMockState(),
    scenario: scenario(tree),
  };
}
