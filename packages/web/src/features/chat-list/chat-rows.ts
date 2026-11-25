import type { TrackerRow } from "@pi-canopy/shared/api/views";
import type { ThreadStatus, ThreadStatusKind } from "@pi-canopy/shared/threads/thread-status";
import { matchesFilter, type ThreadFilter } from "@/features/graph/filter/filter";
import { formatRelativeTime } from "./relative-time";

/** The Chats sort menu: newest activity (the default), newest created, or status rank. */
export type ChatSort = "activity" | "created" | "status";

/** The default sort; the URL leaves it out. */
export const DEFAULT_CHAT_SORT = "activity" satisfies ChatSort;

export const CHAT_SORTS = ["activity", "created", "status"] as const satisfies readonly ChatSort[];

export const CHAT_SORT_LABEL = {
  activity: "Recent activity",
  created: "Date created",
  status: "Status",
} as const satisfies Record<ChatSort, string>;

/**
 * The Chats page's search params: the graph's thread filter in the same URL format (so Graph and
 * Chats carry it over), plus the root (the graph keeps it in the path) and the sort.
 */
export type ChatsSearch = ThreadFilter & {
  readonly root?: string;
  readonly sort?: ChatSort;
};

/**
 * The status sort's order: active threads first, in FR-12 order, then settled threads last.
 * `completing` is a short step at the end of a build, so it sits with Building; `idle` has no chip
 * and sits after Ready. Inside one status, rows sort by last activity, newest first.
 *
 * The server sorts `GET /tracker` the same way; keep the two in step:
 * completing, building, discussing, splitting, queued, failed, waiting, needs_you, behind_dep,
 * waiting_on_sibling, ready, idle, done, dropped, archived.
 */
export const CHAT_STATUS_ORDER = [
  "completing",
  "building",
  "discussing",
  "splitting",
  "queued",
  "failed",
  "waiting",
  "needs_you",
  "behind_dep",
  "waiting_on_sibling",
  "ready",
  "idle",
  "done",
  "dropped",
  "archived",
] as const satisfies readonly ThreadStatusKind[];

const STATUS_RANK: ReadonlyMap<ThreadStatusKind, number> = new Map(
  CHAT_STATUS_ORDER.map((kind, index) => [kind, index]),
);

/** Status rank for the status sort (`CHAT_STATUS_ORDER`); lower sorts first. */
function statusRank(status: ThreadStatus): number {
  return STATUS_RANK.get(status.kind) ?? CHAT_STATUS_ORDER.length;
}

/**
 * The rows Chats lists: the W8 filter (text, status groups, mode, tags) and, with "Hide
 * settled", no settled rows. The list is flat, so no ancestor is kept for context.
 */
export function filterChatRows(rows: readonly TrackerRow[], filter: ThreadFilter): TrackerRow[] {
  return rows.filter((row) => matchesFilter(row, filter));
}

/** Sort a copy: by status rank then newest activity, by newest activity, or newest created. */
export function sortChatRows(rows: readonly TrackerRow[], sort: ChatSort): TrackerRow[] {
  switch (sort) {
    case "status":
      return rows.toSorted(
        (a, b) =>
          statusRank(a.status) - statusRank(b.status) || b.lastActivityAt - a.lastActivityAt,
      );
    case "activity":
      return rows.toSorted((a, b) => b.lastActivityAt - a.lastActivityAt);
    case "created":
      return rows.toSorted((a, b) => b.createdAt - a.createdAt);
  }
}

/** The meta line's parts, dot-separated on screen (W11.1). */
export function chatMeta(
  row: Pick<TrackerRow, "kind" | "rootTitle" | "tags" | "messageCount" | "lastActivityAt">,
  { showRoot, now }: { showRoot: boolean; now: number },
): string[] {
  const count = row.messageCount;
  return [
    // A HEAD's title is its root's title: naming the root again adds nothing.
    ...(showRoot && row.kind !== "head" && row.rootTitle !== "" ? [row.rootTitle] : []),
    ...row.tags,
    `${count} ${count === 1 ? "message" : "messages"}`,
    formatRelativeTime(row.lastActivityAt, now),
  ];
}
