import type { ChatListItem } from "./chat-list-item";
import type { RootSummary } from "./root-summary";
import type { Task } from "@pi-canopy/shared/tasks/task";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import { MOCK_PROJECT_ID } from "./projects-mock";

/**
 * A project to Close and Reopen (`POST /threads/:id/close-tree`): a feature root, the session that
 * started it, and a plain root chat. Every tree has a thread that needs you, so Next and the
 * session list have rows from inside and outside the tree that closes. `running` adds a building
 * node to the feature: Close then refuses with `tree_busy`, and only archiving puts the tree away.
 */
export const TREE_CLOSE_IDS = {
  feature: "feat-close",
  featureAsk: "feat-close-ask",
  featureBuild: "feat-close-build",
  featureRun: "feat-close-run",
  starter: "root-starter",
  plain: "root-plain",
  plainAsk: "root-plain-ask",
  task: "task-close",
} as const;

const ASK = { kind: "needs_you", cause: "ask_user" } as const;

function row(
  fields: Pick<ChatListItem, "id" | "rootId" | "title" | "status"> & Partial<ChatListItem>,
  now: number,
): ChatListItem {
  const head = fields.id === fields.rootId;
  return {
    parentId: head ? null : fields.rootId,
    kind: head ? "head" : "fork",
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    messageCount: 2,
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: now,
    ...fields,
  };
}

function rootSummary(
  id: string,
  title: string,
  now: number,
  feature?: RootSummary["feature"],
): RootSummary {
  return {
    id,
    title,
    projectId: MOCK_PROJECT_ID,
    repo: { path: "/Users/dev/code/pi-canopy", baseBranch: "main", baseSha: "4f2a9c1" },
    baseShortSha: "4f2a9c1",
    createdAt: now,
    lastActivityAt: now,
    threadCount: 3,
    statusCounts: { idle: 1, needs_you: 1 },
    ...(feature === undefined ? {} : { feature }),
  };
}

export function treeCloseData(
  now: number,
  { running = false }: { running?: boolean } = {},
): { roots: RootSummary[]; threads: ChatListItem[]; tasks: Task[] } {
  const ids = TREE_CLOSE_IDS;
  const roots = [
    rootSummary(ids.feature, "Paste screenshots", now, {
      of: ids.starter,
      branch: "canopy/feat-paste-screenshots",
      base: "main",
      mergeState: "none",
      progress: { done: 1, total: 3, needsYou: 1 },
    }),
    rootSummary(ids.plain, "Plain chat", now - 1_000),
    rootSummary(ids.starter, "Plan the composer", now - 30),
  ];
  const threads: ChatListItem[] = [
    row(
      {
        id: ids.feature,
        rootId: ids.feature,
        title: "Paste screenshots",
        status: { kind: "idle" },
        taskId: ids.task,
      },
      now,
    ),
    row(
      {
        id: ids.featureAsk,
        rootId: ids.feature,
        title: "Paste handler",
        status: ASK,
        mode: "build",
      },
      now - 10,
    ),
    row(
      {
        id: ids.featureBuild,
        rootId: ids.feature,
        title: "Size check",
        status: { kind: "idle" },
        mode: "build",
      },
      now - 20,
    ),
    row(
      { id: ids.plain, rootId: ids.plain, title: "Plain chat", status: { kind: "idle" } },
      now - 1_000,
    ),
    row({ id: ids.plainAsk, rootId: ids.plain, title: "Plain question", status: ASK }, now - 1_010),
    row(
      { id: ids.starter, rootId: ids.starter, title: "Plan the composer", status: ASK },
      now - 30,
    ),
    ...(running
      ? [
          row(
            {
              id: ids.featureRun,
              rootId: ids.feature,
              title: "Drop overlay",
              status: { kind: "building" },
              mode: "build",
            },
            now - 50,
          ),
        ]
      : []),
  ];
  const tasks: Task[] = [
    {
      id: ids.task,
      projectId: MOCK_PROJECT_ID,
      slug: "paste-screenshots",
      title: "Paste screenshots",
      body: "Paste screenshots straight into the composer.",
      kind: "feature",
      tags: [],
      blockedBy: [],
      takenBy: ids.feature,
      threads: [ids.feature],
      closed: null,
      filedBy: { kind: "user" },
      createdAt: now,
      updatedAt: now,
    },
  ];
  return { roots, threads, tasks };
}
