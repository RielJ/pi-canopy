import type { TrackerRow } from "@pi-canopy/shared/api/views";
import { isSettledLifecycle } from "@pi-canopy/shared/threads/fork-group";
import { z } from "zod";
import { matchesFilter } from "@/features/graph/filter/filter";
import { formatRelativeTime } from "./relative-time";

/**
 * The Chats page's search params (tracker spec FR-C2, C4): the title search and the Archived
 * toggle. Old links that carry the former root, sort and filter params still load; those are
 * ignored.
 */
export interface ChatsSearch {
  readonly q?: string;
  readonly archived?: true;
}

/** A bad value drops that one param instead of failing the route. */
const ChatsSearchSchema = z.object({
  q: z.string().optional().catch(undefined),
  archived: z
    .preprocess((value) => (value === "true" ? true : value), z.literal(true))
    .optional()
    .catch(undefined),
});

export function validateChatsSearch(search: Record<string, unknown>): ChatsSearch {
  const { q, archived } = ChatsSearchSchema.parse(search);
  // Every key, even when undefined: the router spreads this over the raw params.
  return { q, archived };
}

/**
 * The rows Chats lists (FR-C1, C3, C4): the project's graph threads, never the Improve root's
 * drivers; archived threads only behind the Archived toggle; the title search; newest activity
 * first. A put-away tree (spec §3) shows as its top archived row; the rows under it fold into that
 * row's `foldedCounts`.
 */
export function chatListRows(
  rows: readonly TrackerRow[],
  {
    q,
    archived,
    improveRootId,
  }: { q: string | undefined; archived: boolean; improveRootId: string | null | undefined },
): TrackerRow[] {
  return rows
    .filter(
      (row) =>
        row.rootId !== improveRootId &&
        row.archived === archived &&
        row.archivedAncestor === undefined &&
        matchesFilter(row, { q }),
    )
    .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt);
}

/**
 * For each top archived row (archived, nothing archived above it), how many rows sit under it in
 * its put-away tree. A row's `archivedAncestor` is the nearest one, so the walk follows it up to
 * the top.
 */
export function foldedCounts(rows: readonly TrackerRow[]): ReadonlyMap<string, number> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const topOf = (row: TrackerRow): string => {
    const seen = new Set<string>();
    let current = row;
    while (current.archivedAncestor !== undefined && !seen.has(current.id)) {
      seen.add(current.id);
      const above = byId.get(current.archivedAncestor.id);
      if (above === undefined) return current.archivedAncestor.id;
      current = above;
    }
    return current.id;
  };
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.archivedAncestor === undefined) continue;
    const top = topOf(row);
    counts.set(top, (counts.get(top) ?? 0) + 1);
  }
  return counts;
}

export interface BranchProgress {
  readonly settled: number;
  readonly total: number;
}

/**
 * FR-C3 "n/m branches": for each HEAD with branches, how many of its direct branches are settled
 * (completed or dropped) out of all of them. Counted from the rows the server sent, archived
 * branches included when the list holds them.
 */
export function branchProgress(rows: readonly TrackerRow[]): ReadonlyMap<string, BranchProgress> {
  const heads = new Set(rows.filter((row) => row.kind === "head").map((row) => row.id));
  const progress = new Map<string, BranchProgress>();
  for (const row of rows) {
    if (row.parentId === null || !heads.has(row.parentId) || row.kind === "head") continue;
    const current = progress.get(row.parentId) ?? { settled: 0, total: 0 };
    progress.set(row.parentId, {
      settled: current.settled + (isSettledLifecycle(row.lifecycle) ? 1 : 0),
      total: current.total + 1,
    });
  }
  return progress;
}

/** The meta line's parts, dot-separated on screen (FR-C3). */
export function chatMeta(
  row: Pick<TrackerRow, "messageCount" | "lastActivityAt">,
  {
    branches,
    now,
    folded = 0,
  }: { branches: BranchProgress | undefined; now: number; folded?: number },
): string[] {
  const count = row.messageCount;
  return [
    `${count} ${count === 1 ? "message" : "messages"}`,
    ...(branches === undefined ? [] : [`${branches.settled}/${branches.total} branches`]),
    ...(folded === 0 ? [] : [`+${folded} ${folded === 1 ? "thread" : "threads"}`]),
    formatRelativeTime(row.lastActivityAt, now),
  ];
}
