import type { Task } from "@pi-canopy/shared/contract/tasks/task";
import { defaultRunSettingsView } from "@pi-canopy/shared/contract/settings/run-settings";
import type { ChatListItem } from "./chat-list-item";
import type { MockForkGroup } from "./fork-mock";
import { MOCK_PROJECT_ID } from "./projects-mock";
import type { RootSummary } from "./root-summary";
import { sampleTranscripts } from "./sample-transcripts";
import { statusGallery } from "./status-gallery";
import type { ThreadView } from "./thread-fixtures";

/**
 * The dev mock's loop factory scenarios (`just mock`, F45). Both samples are on by default:
 * `?improve=empty` keeps the Improve root with no drivers, `?improve=none` and `?feature=none`
 * leave the Improve root and the feature roots out. `?tasks=none` starts with no Tracker tasks,
 * for the Tracker's empty states. Unit tests build state with `createMockApi`, so these never
 * reach them.
 */
export interface MockScenarios {
  readonly improve: "sample" | "empty" | "none";
  readonly feature: "sample" | "none";
  readonly tasks: "sample" | "none";
}

export function mockScenarios(search: string): MockScenarios {
  const params = new URLSearchParams(search);
  const improve = params.get("improve");
  return {
    improve: improve === "empty" || improve === "none" ? improve : "sample",
    feature: params.get("feature") === "none" ? "none" : "sample",
    tasks: params.get("tasks") === "none" ? "none" : "sample",
  };
}

/**
 * `data` for a scenario's tasks: unchanged for `sample`; for `none`, no tasks, and no thread keeps
 * a `taskId` (a card would point at a task that does not exist).
 */
export function withTaskScenario<T extends { threads: ChatListItem[]; tasks: Task[] }>(
  data: T,
  tasks: MockScenarios["tasks"],
): T {
  if (tasks === "sample") return data;
  return {
    ...data,
    tasks: [],
    threads: data.threads.map(({ taskId: _taskId, ...thread }) => thread),
  };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Sample data for the dev mock and the screenshots: every chat opens to a transcript. Times are
 * relative to `now`.
 */
export function sampleData(now: number): {
  roots: RootSummary[];
  threads: ChatListItem[];
  threadViews: Record<string, ThreadView>;
  forkGroups: MockForkGroup[];
  summaries: Record<string, string>;
  tasks: Task[];
} {
  const rootId = "root-canopy";
  const docsId = "root-docs";
  const roots: RootSummary[] = [
    {
      id: rootId,
      title: "pi-canopy web shell",
      repo: { path: "/Users/dev/code/pi-canopy", baseBranch: "main", baseSha: "4f2a9c1" },
      baseShortSha: "4f2a9c1",
      createdAt: now - 3 * DAY,
      lastActivityAt: now - 2 * MINUTE,
      threadCount: 6,
      statusCounts: { discussing: 1, needs_you: 1, waiting: 1, done: 1, queued: 1, failed: 1 },
    },
    {
      id: docsId,
      title: "Docs refresh",
      repo: { path: "/Users/dev/code/docs", baseBranch: "main", baseSha: "a19e0b7" },
      baseShortSha: "a19e0b7",
      createdAt: now - 6 * DAY,
      lastActivityAt: now - 2 * DAY,
      threadCount: 2,
      statusCounts: { idle: 1, building: 1 },
    },
  ];

  const thread = (
    item: Omit<
      ChatListItem,
      "archived" | "lifecycle" | "mode" | "dependsOn" | "pulledFrom" | "settings"
    > &
      Partial<ChatListItem>,
  ) =>
    ({
      archived: false,
      lifecycle: "active",
      mode: "discuss",
      dependsOn: [],
      pulledFrom: [],
      settings: defaultRunSettingsView(),
      ...item,
    }) satisfies ChatListItem;

  const threads: ChatListItem[] = [
    thread({
      id: rootId,
      rootId,
      parentId: null,
      kind: "head",
      title: "pi-canopy web shell",
      messageCount: 42,
      status: { kind: "waiting", settled: 2, total: 5 },
      lastActivityAt: now - 2 * MINUTE,
    }),
    thread({
      id: "t-router",
      rootId,
      parentId: rootId,
      kind: "fork",
      title: "Pick a router: TanStack vs React Router",
      messageCount: 12,
      status: { kind: "discussing" },
      // FR-11a: user tags in the header, and agent suggestions as dashed chips.
      tags: ["web", "routing"],
      suggestedTags: ["tanstack", "spike"],
      lastActivityAt: now - 4 * MINUTE,
    }),
    thread({
      id: "t-auth",
      rootId,
      parentId: rootId,
      kind: "fork",
      title: "Cookie sessions with better-auth one-time tokens",
      messageCount: 9,
      status: { kind: "needs_you", cause: "ask_user" },
      dependsOn: ["t-router"],
      tags: ["auth", "server"],
      // Tracker FR-G2: it has taken task-4, so its card shows the Bug chip and "unblocks 1".
      taskId: "task-4",
      lastActivityAt: now - 25 * MINUTE,
    }),
    thread({
      id: "t-build-list",
      rootId,
      parentId: rootId,
      kind: "fork",
      title: "Build the chat list",
      mode: "build",
      messageCount: 3,
      status: { kind: "queued", position: 1 },
      // W7.2: the retried build waits for a worktree, so the chat shows it as a queued bubble.
      queuedMessage: { text: "Retry the build now that the router merged.", imageCount: 0 },
      dependsOn: ["t-router", "t-theme"],
      lastActivityAt: now - 3 * HOUR,
    }),
    thread({
      id: "t-theme",
      rootId,
      parentId: rootId,
      kind: "side_quest",
      title: "Dark theme tokens",
      lifecycle: "completed",
      messageCount: 18,
      status: { kind: "done" },
      lastActivityAt: now - 5 * HOUR,
    }),
    thread({
      id: "t-msw",
      rootId,
      parentId: "t-router",
      kind: "fork",
      title: "Mock the API with msw",
      messageCount: 6,
      status: { kind: "failed", reason: "Provider returned 529 overloaded" },
      // Its completion turn errored, so the router's fork card shows Summary failed and Retry.
      completion: { state: "failed", error: "Provider returned 529 overloaded" },
      lastActivityAt: now - 1 * DAY,
    }),
    thread({
      id: docsId,
      rootId: docsId,
      parentId: null,
      kind: "head",
      title: "Docs refresh",
      messageCount: 7,
      status: { kind: "idle" },
      lastActivityAt: now - 2 * DAY,
    }),
    thread({
      id: "t-docs-build",
      rootId: docsId,
      parentId: docsId,
      kind: "fork",
      title: "Rewrite the README quick start",
      mode: "build",
      messageCount: 4,
      status: { kind: "building" },
      lastActivityAt: now - 2 * DAY - HOUR,
    }),
    thread({
      id: "t-old",
      rootId: docsId,
      parentId: docsId,
      kind: "fork",
      title: "Old API reference draft",
      archived: true,
      messageCount: 2,
      status: { kind: "archived" },
      lastActivityAt: now - 5 * DAY,
    }),
  ];

  // The head's branches, anchored at its sixth entry (an answer). One is Done, so it reads 1/4.
  const forkGroups: MockForkGroup[] = [
    {
      id: "g-canopy",
      parentId: rootId,
      anchorKey: "a6",
      state: "open",
      branchIds: ["t-router", "t-auth", "t-build-list", "t-theme"],
    },
    {
      id: "g-router",
      parentId: "t-router",
      anchorKey: "a2",
      state: "open",
      branchIds: ["t-msw"],
    },
  ];

  // Every status lives on its own root, so the sample roots stay small.
  const gallery = statusGallery(now);
  forkGroups.push(gallery.group);

  return {
    roots: [...roots, gallery.root],
    threads: [...threads, ...gallery.threads],
    threadViews: { ...sampleTranscripts(), ...gallery.threadViews },
    forkGroups,
    summaries: {
      "t-theme": "Dark tokens live in index.css under .dark; body and muted text both pass AA.",
    },
    tasks: sampleTasks(now),
  };
}

/**
 * Tracker tasks for the dev mock (tracker spec FR-T1): every derived state (ready, taken, waiting,
 * done, dropped), all three kinds, one task that blocks two others and one worst-case long title.
 */
export function sampleTasks(now: number): Task[] {
  const task = (item: Pick<Task, "id" | "slug" | "title" | "kind"> & Partial<Task>): Task => ({
    projectId: MOCK_PROJECT_ID,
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
    // Ready, and blocks two others (unblocks 2).
    task({
      id: "task-1",
      slug: "sync-socket-drops-on-resume",
      title: "Sync socket drops after the phone resumes from sleep",
      kind: "bug",
      body: "Lock the phone for a minute, unlock it: the list stops updating until reload.",
      tags: ["sync", "mobile"],
      filedBy: { kind: "thread", threadId: "t-router" },
      createdAt: now - 2 * DAY,
      updatedAt: now - 2 * DAY,
    }),
    // Waiting on task-1.
    task({
      id: "task-2",
      slug: "offline-banner",
      title: "Show an offline banner while the socket reconnects",
      kind: "feature",
      tags: ["sync"],
      blockedBy: ["task-1"],
    }),
    // Waiting on task-1 and the taken task-4, with the long worst-case title.
    task({
      id: "task-3",
      slug: "should-reconnect-replay-every-missed-patch",
      // 119 characters, one under MAX_TASK_TITLE_LENGTH.
      title:
        "Should a reconnect replay every patch the client missed, or send one reset frame per topic even if it resends all rows?",
      kind: "question",
      blockedBy: ["task-1", "task-4"],
      filedBy: { kind: "thread", threadId: "t-auth" },
    }),
    // Taken by a live thread (t-auth, whose graph card shows it); task-3 waits on it.
    task({
      id: "task-4",
      slug: "cookie-refresh-race",
      title: "Two tabs refresh the session cookie at once and one logs out",
      kind: "bug",
      tags: ["auth"],
      takenBy: "t-auth",
      threads: ["t-auth"],
      updatedAt: now - 25 * MINUTE,
    }),
    // Done.
    task({
      id: "task-5",
      slug: "dark-theme-tokens",
      title: "Dark theme tokens for the chat surfaces",
      kind: "feature",
      threads: ["t-theme"],
      closed: "done",
      updatedAt: now - 5 * HOUR,
    }),
    // Dropped.
    task({
      id: "task-6",
      slug: "which-router",
      title: "Which router: TanStack or React Router?",
      kind: "question",
      closed: "dropped",
      updatedAt: now - 3 * HOUR,
    }),
  ];
}
