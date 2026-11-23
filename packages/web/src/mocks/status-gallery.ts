import {
  THREAD_STATUS_PRECEDENCE,
  type ChatListItem,
  type ThreadStatus,
  type ThreadStatusKind,
} from "@pi-canopy/shared";
import type { MockForkGroup } from "./fork-mock";
import { assistantEntry, assistantMessage, threadView, userEntry } from "./thread-fixtures";

/** One branch per status kind, so `just mock` shows every chip on one card. */
const GALLERY: { readonly [K in ThreadStatusKind]: { title: string; status: ThreadStatus } } = {
  archived: { title: "Old API reference draft", status: { kind: "archived" } },
  dropped: { title: "Generate docs from JSDoc", status: { kind: "dropped" } },
  done: { title: "Pick a docs theme", status: { kind: "done" } },
  completing: { title: "Fix broken links", status: { kind: "completing" } },
  building: { title: "Rewrite the README quick start", status: { kind: "building" } },
  discussing: { title: "Outline the tutorial", status: { kind: "discussing" } },
  queued: { title: "Add a changelog page", status: { kind: "queued", position: 2 } },
  failed: { title: "Screenshot the chat view", status: { kind: "failed", reason: "Timed out" } },
  waiting: { title: "Restructure the guides", status: { kind: "waiting", settled: 1, total: 3 } },
  waiting_on_sibling: { title: "Publish the docs site", status: { kind: "waiting_on_sibling" } },
  behind_dep: { title: "Add search", status: { kind: "behind_dep" } },
  ready: { title: "Write the FAQ", status: { kind: "ready" } },
  needs_you: {
    title: "Pick the docs host",
    status: { kind: "needs_you", cause: "ask_user" },
  },
  idle: { title: "Review the glossary", status: { kind: "idle" } },
};

/** Ids the gallery reuses from `sampleData` instead of adding its own thread. */
const EXISTING: Partial<Record<ThreadStatusKind, string>> = {
  archived: "t-old",
  building: "t-docs-build",
};

const LIFECYCLE: Partial<Record<ThreadStatusKind, ChatListItem["lifecycle"]>> = {
  dropped: "dropped",
  done: "completed",
  ready: "draft",
  waiting_on_sibling: "draft",
};

/**
 * A fork group under `parentId` with one branch per status kind (task C: "a group with every branch
 * status"), the threads it adds and their transcripts. `archived` and `building` reuse the sample
 * threads that already have those statuses.
 */
export function statusGallery({
  now,
  rootId,
  parentId,
  anchorEntryId,
}: {
  now: number;
  rootId: string;
  parentId: string;
  anchorEntryId: string;
}): {
  threads: ChatListItem[];
  threadViews: Record<string, unknown>;
  group: MockForkGroup;
} {
  const threads: ChatListItem[] = [];
  const threadViews: Record<string, unknown> = {};
  const branchIds = THREAD_STATUS_PRECEDENCE.map((kind, index) => {
    const existing = EXISTING[kind];
    if (existing !== undefined) return existing;
    const { title, status } = GALLERY[kind];
    const id = `t-docs-${kind.replaceAll("_", "-")}`;
    threads.push({
      id,
      rootId,
      parentId,
      kind: index % 3 === 0 ? "side_quest" : "fork",
      title,
      mode: kind === "queued" ? "build" : "discuss",
      lifecycle: LIFECYCLE[kind] ?? "active",
      archived: false,
      messageCount: 2,
      status,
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
  return {
    threads,
    threadViews,
    group: { id: "g-docs", parentId, anchorEntryId, state: "open", branchIds },
  };
}
