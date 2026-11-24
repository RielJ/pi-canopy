import type { ChatListItem, CompletionView, RootSummary } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import {
  THREAD_STATUS_PRECEDENCE,
  type ThreadStatus,
  type ThreadStatusKind,
} from "@pi-canopy/shared/threads/thread-status";
import type { MockForkGroup } from "./fork-mock";
import { assistantEntry, assistantMessage, threadView, userEntry } from "./thread-fixtures";

/** One branch per status kind, so `just mock` shows every chip on one card. */
const GALLERY: {
  readonly [K in ThreadStatusKind]: {
    title: string;
    status: ThreadStatus;
    completion?: CompletionView;
    /** A draft's brief (W5.1); the Ready branch is a side quest, so its page shows it. */
    brief?: string;
  };
} = {
  archived: { title: "Retired migration guide", status: { kind: "archived" } },
  dropped: { title: "Generate docs from JSDoc", status: { kind: "dropped" } },
  done: { title: "Pick a docs theme", status: { kind: "done" } },
  completing: {
    title: "Fix broken links",
    status: { kind: "completing" },
    completion: { state: "running" },
  },
  building: { title: "Port the examples to TypeScript", status: { kind: "building" } },
  discussing: { title: "Outline the tutorial", status: { kind: "discussing" } },
  splitting: { title: "Plan the API reference", status: { kind: "splitting" } },
  queued: { title: "Add a changelog page", status: { kind: "queued", position: 2 } },
  failed: { title: "Screenshot the chat view", status: { kind: "failed", reason: "Timed out" } },
  waiting: { title: "Restructure the guides", status: { kind: "waiting", settled: 1, total: 3 } },
  waiting_on_sibling: { title: "Publish the docs site", status: { kind: "waiting_on_sibling" } },
  behind_dep: { title: "Add search", status: { kind: "behind_dep" } },
  ready: {
    title: "Write the FAQ",
    status: { kind: "ready" },
    brief:
      "Goal: a FAQ page that answers the ten questions users ask most in issues.\nContext: the docs theme is picked; reuse its callout component.\nConstraints: no new dependencies; link to the guides instead of repeating them.",
  },
  needs_you: {
    title: "Pick the docs host",
    status: { kind: "needs_you", cause: "ask_user" },
  },
  idle: { title: "Review the glossary", status: { kind: "idle" } },
};

/** The gallery's root and head thread: `/r/status-gallery`, the id the graph mock serves too. */
export const STATUS_GALLERY_ROOT_ID = "status-gallery";
const STATUS_GALLERY_TITLE = "Every status";

const LIFECYCLE: Partial<Record<ThreadStatusKind, ChatListItem["lifecycle"]>> = {
  dropped: "dropped",
  done: "completed",
  ready: "draft",
  waiting_on_sibling: "draft",
};

/**
 * Its own root (`STATUS_GALLERY_ROOT_ID`, "Every status"): a head whose one fork group has a branch
 * per status kind (task C: "a group with every branch status"), so the chat list and the fork card
 * show every chip, and the sample roots stay small. Branch ids match the graph mock's nodes
 * (`status-gallery-<kind>`), so a graph card opens its chat.
 */
export function statusGallery(now: number): {
  root: RootSummary;
  threads: ChatListItem[];
  threadViews: Record<string, unknown>;
  group: MockForkGroup;
} {
  const rootId = STATUS_GALLERY_ROOT_ID;
  const head: ChatListItem = {
    id: rootId,
    rootId,
    parentId: null,
    kind: "head",
    title: STATUS_GALLERY_TITLE,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    messageCount: 2,
    // Done, dropped and archived have settled.
    status: { kind: "waiting", settled: 3, total: THREAD_STATUS_PRECEDENCE.length },
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: now - 3 * 24 * 60 * 60_000,
  };
  const threads: ChatListItem[] = [head];
  const threadViews: Record<string, unknown> = {
    [rootId]: threadView({
      entries: [
        userEntry(1, "Open one branch per status, so every chip shows."),
        assistantEntry(
          2,
          assistantMessage({
            content: [{ type: "text", text: "Done: one branch per status, all in one group." }],
          }),
        ),
      ],
    }),
  };
  const branchIds = THREAD_STATUS_PRECEDENCE.map((kind, index) => {
    const { title, status, completion, brief } = GALLERY[kind];
    const id = `${rootId}-${kind}`;
    threads.push({
      id,
      rootId,
      parentId: rootId,
      kind: index % 3 === 0 ? "side_quest" : "fork",
      title,
      mode: kind === "queued" || kind === "building" ? "build" : "discuss",
      lifecycle: LIFECYCLE[kind] ?? "active",
      archived: kind === "archived",
      messageCount: 2,
      status,
      ...(completion === undefined ? {} : { completion }),
      ...(brief === undefined ? {} : { brief }),
      dependsOn: [],
      pulledFrom: [],
      settings: defaultRunSettingsView(),
      lastActivityAt: now - (3 * 24 + index) * 60 * 60_000,
    });
    threadViews[id] = threadView({
      entries: [
        userEntry(1, title),
        assistantEntry(
          2,
          assistantMessage({ content: [{ type: "text", text: `Working on: ${title}.` }] }),
        ),
      ],
    });
    return id;
  });
  const live = threads.filter((thread) => !thread.archived);
  const statusCounts: RootSummary["statusCounts"] = {};
  for (const { status } of live) statusCounts[status.kind] = (statusCounts[status.kind] ?? 0) + 1;
  const root: RootSummary = {
    id: rootId,
    title: STATUS_GALLERY_TITLE,
    repo: { path: "/Users/dev/code/status-gallery", baseBranch: "main", baseSha: "5c3e2d1" },
    baseShortSha: "5c3e2d1",
    createdAt: now - 4 * 24 * 60 * 60_000,
    lastActivityAt: head.lastActivityAt,
    threadCount: live.length,
    statusCounts,
  };
  return {
    root,
    threads,
    threadViews,
    group: { id: `g-${rootId}`, parentId: rootId, anchorEntryId: "2", state: "open", branchIds },
  };
}
