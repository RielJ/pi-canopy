// @ts-nocheck CP3a-2d: convert to contract rows
import type { ChatListItem, CompletionView, RootSummary } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import {
  THREAD_STATUS_PRECEDENCE,
  type ThreadStatus,
  type ThreadStatusKind,
} from "@pi-canopy/shared/threads/thread-status";
import type { MockForkGroup } from "./fork-mock";
import {
  assistantEntry,
  assistantMessage,
  threadView,
  toolResultEntry,
  userEntry,
} from "./thread-fixtures";

const DOCS_HOST_QUESTION =
  "Should the docs live on GitHub Pages (free, deploys from the repo) or Cloudflare Pages (preview deploys per branch)?";

/**
 * The Needs-you branch's reply: Needs you in `ask_user` mode means the agent called `ask_user`
 * (§12.3), so the transcript shows the question it waits on, as the server stores it.
 */
function askUserEntries(title: string) {
  return [
    userEntry(1, title),
    assistantEntry(
      2,
      assistantMessage({
        content: [
          { type: "text", text: "Both hosts fit the build. I need one decision before I go on." },
          {
            type: "toolCall",
            id: "ask-docs-host",
            name: "ask_user",
            arguments: { question: DOCS_HOST_QUESTION },
          },
        ],
        stopReason: "toolUse",
      }),
    ),
    toolResultEntry(3, {
      toolCallId: "ask-docs-host",
      toolName: "ask_user",
      text: "The user sees your question. Stop here and do not answer it yourself; their reply arrives as the next message.",
      details: { question: DOCS_HOST_QUESTION },
    }),
  ];
}

/**
 * One branch per status kind, so `just mock` shows every chip on one card. Each id is a hex string
 * with its own first character, so short ids read like real ones (`a4e1`), not `status-gallery-bu`.
 */
const GALLERY: {
  readonly [K in ThreadStatusKind]: {
    id: string;
    title: string;
    status: ThreadStatus;
    completion?: CompletionView;
    /** A draft's brief (W5.1); the Ready branch is a side quest, so its page shows it. */
    brief?: string;
  };
} = {
  archived: { id: "a4e1c9f2", title: "Retired migration guide", status: { kind: "archived" } },
  dropped: { id: "d7b20f6e", title: "Generate docs from JSDoc", status: { kind: "dropped" } },
  done: { id: "0d3e5a71", title: "Pick a docs theme", status: { kind: "done" } },
  completing: {
    id: "c18f42b0",
    title: "Fix broken links",
    status: { kind: "completing" },
    completion: { state: "running" },
  },
  building: {
    id: "b6a07e39",
    title: "Port the examples to TypeScript",
    status: { kind: "building" },
  },
  discussing: { id: "9f2c1d84", title: "Outline the tutorial", status: { kind: "discussing" } },
  splitting: { id: "5e8b3a17", title: "Plan the API reference", status: { kind: "splitting" } },
  checking: { id: "ab31c7e0", title: "Add the API examples", status: { kind: "checking" } },
  checks_queued: {
    id: "ce5f0b28",
    title: "Lint the snippets",
    status: { kind: "checks_queued", since: Date.now() - 95_000 },
  },
  waiting_on_node: {
    id: "fa0d6e13",
    title: "Document the auth flow",
    status: { kind: "waiting_on_node", nodeId: "b6a07e39", title: "Port the examples" },
  },
  waiting_on_parent: {
    id: "da82e4c1",
    title: "Write the quickstart",
    status: { kind: "waiting_on_parent", handedOverFrom: "Port the examples" },
  },
  merged: { id: "1c4d8e2a", title: "Ship the docs site", status: { kind: "merged" } },
  queued: {
    id: "4a7d90c5",
    title: "Add a changelog page",
    status: { kind: "queued", position: 2 },
  },
  failed: {
    id: "f03b6c28",
    title: "Screenshot the chat view",
    status: { kind: "failed", reason: "Timed out" },
  },
  waiting: {
    id: "7c5e2b90",
    title: "Restructure the guides",
    status: { kind: "waiting", settled: 1, total: 3 },
  },
  waiting_on_sibling: {
    id: "8b1f4d63",
    title: "Publish the docs site",
    status: { kind: "waiting_on_sibling" },
  },
  behind_dep: { id: "2e9a6f05", title: "Add search", status: { kind: "behind_dep" } },
  ready: {
    id: "e5d8c3a6",
    title: "Write the FAQ",
    status: { kind: "ready" },
    brief:
      "Goal: a FAQ page that answers the ten questions users ask most in issues.\nContext: the docs theme is picked; reuse its callout component.\nConstraints: no new dependencies; link to the guides instead of repeating them.",
  },
  needs_you: {
    id: "3b6f0a92",
    title: "Pick the docs host",
    status: { kind: "needs_you", cause: "ask_user" },
  },
  idle: { id: "6d4a8e17", title: "Review the glossary", status: { kind: "idle" } },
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
 * show every chip, and the sample roots stay small. The graph mock builds this root's graph from
 * these threads, so a graph card opens its chat.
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
    const { id, title, status, completion, brief } = GALLERY[kind];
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
      entries:
        kind === "needs_you"
          ? askUserEntries(title)
          : [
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
