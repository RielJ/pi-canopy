import type { ChatListItem, RootSummary } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import type { MockForkGroup } from "./fork-mock";
import { sampleTranscripts } from "./sample-transcripts";
import { statusGallery } from "./status-gallery";

/**
 * The dev mock's loop factory scenarios (`just mock`, F45). Both samples are on by default:
 * `?improve=empty` keeps the Improve root with no drivers, `?improve=none` and `?feature=none`
 * leave the Improve root and the feature roots out. Unit tests build state with `createMockApi`, so
 * these never reach them.
 */
export interface MockScenarios {
  readonly improve: "sample" | "empty" | "none";
  readonly feature: "sample" | "none";
}

export function mockScenarios(search: string): MockScenarios {
  const params = new URLSearchParams(search);
  const improve = params.get("improve");
  return {
    improve: improve === "empty" || improve === "none" ? improve : "sample",
    feature: params.get("feature") === "none" ? "none" : "sample",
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
  threadViews: Record<string, unknown>;
  forkGroups: MockForkGroup[];
  summaries: Record<string, string>;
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
      anchorEntryId: "6",
      state: "open",
      branchIds: ["t-router", "t-auth", "t-build-list", "t-theme"],
    },
    {
      id: "g-router",
      parentId: "t-router",
      anchorEntryId: "2",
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
  };
}
