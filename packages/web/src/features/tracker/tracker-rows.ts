import type { TrackerRow } from "@pi-canopy/shared/api/views";
import type { ThreadStatus, ThreadStatusKind } from "@pi-canopy/shared/threads/thread-status";
import { matchesFilter, type ThreadFilter } from "@/features/graph/filter/filter";

/** The Tracker's sort menu (W11.1): status rank (the default), last activity, or created. */
export type TrackerSort = "status" | "activity" | "created";

export const TRACKER_SORTS = [
  "status",
  "activity",
  "created",
] as const satisfies readonly TrackerSort[];

export const TRACKER_SORT_LABEL = {
  status: "Status",
  activity: "Last activity",
  created: "Created",
} as const satisfies Record<TrackerSort, string>;

/**
 * The Tracker's search params: the graph's thread filter in the same URL format, plus the root
 * (the graph keeps it in the path) and the sort.
 */
export type TrackerSearch = ThreadFilter & {
  readonly root?: string;
  readonly sort?: TrackerSort;
};

/**
 * The Tracker's status order: active threads first, in FR-12 order, then settled threads last.
 * `completing` is a short step at the end of a build, so it sits with Building; `idle` has no chip
 * and sits after Ready. Inside one status, rows sort by last activity, newest first.
 *
 * The server sorts `GET /tracker` the same way; keep the two in step:
 * completing, building, discussing, splitting, queued, failed, waiting, needs_you, behind_dep,
 * waiting_on_sibling, ready, idle, done, dropped, archived.
 */
export const TRACKER_STATUS_ORDER = [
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
  TRACKER_STATUS_ORDER.map((kind, index) => [kind, index]),
);

/** Status rank for the Tracker sort (`TRACKER_STATUS_ORDER`); lower sorts first. */
export function statusRank(status: ThreadStatus): number {
  return STATUS_RANK.get(status.kind) ?? TRACKER_STATUS_ORDER.length;
}

/**
 * The rows the Tracker lists: the W8 filter (text, status groups, mode, tags) and, with "Hide
 * settled", no settled rows. The list is flat, so no ancestor is kept for context.
 */
export function filterTrackerRows(rows: readonly TrackerRow[], filter: ThreadFilter): TrackerRow[] {
  return rows.filter((row) => matchesFilter(row, filter));
}

/** Sort a copy: by status rank then newest activity, by newest activity, or newest created. */
export function sortTrackerRows(rows: readonly TrackerRow[], sort: TrackerSort): TrackerRow[] {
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

/** Every tag on the rows, sorted, for the tag filter's options. */
export function trackerTags(rows: readonly { readonly tags?: readonly string[] }[]): string[] {
  return [...new Set(rows.flatMap((row) => row.tags ?? []))].toSorted((a, b) => a.localeCompare(b));
}

/** The meta line's parts, dot-separated on screen (W11.1). */
export function trackerMeta(
  row: Pick<TrackerRow, "rootTitle" | "tags">,
  { showRoot }: { showRoot: boolean },
): string[] {
  return [...(showRoot && row.rootTitle !== "" ? [row.rootTitle] : []), ...row.tags];
}
