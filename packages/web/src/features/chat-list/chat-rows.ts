import type { ChatRow } from "@pi-canopy/shared/contract/threads/chat-list";
import { z } from "zod";
import { matchesFilter } from "@/features/graph/filter/filter";
import { formatRelativeTime } from "./relative-time";

/**
 * The Chats page's search params (tracker spec FR-C2, C4): the title search and the Closed &
 * archived toggle. Old links that carry the former root, sort and filter params still load; those are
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
 * drivers; archived and closed threads only behind the Closed & archived toggle; the title search; newest activity
 * first. A put-away tree (spec §3) shows as its top archived row; the rows under it fold into that
 * row's `foldedCounts`.
 */
export function chatListRows(
  rows: readonly ChatRow[],
  {
    q,
    archived,
    improveRootId,
  }: { q: string | undefined; archived: boolean; improveRootId: string | null | undefined },
): ChatRow[] {
  return rows
    .filter((row) => isChatsRow(row, { archived, improveRootId }) && matchesFilter(row, { q }))
    .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt);
}

/** The fields {@link isChatsRow} reads, on a Chats row or a thread list item. */
type ChatsRowFields = Pick<ChatRow, "rootId" | "archived" | "archivedAncestor">;

/**
 * Whether Chats lists `row` before the title search (FR-C1, C4): not under the Improve root, and
 * either open (`archived` false) or the top of a put-away tree in Closed & archived. A closed tree
 * (`POST /threads/:id/close-tree`) archives its root, so it shows only in Closed & archived. The
 * page and the Chats nav badge share it, so the badge counts rows the page shows.
 */
export function isChatsRow(
  row: ChatsRowFields,
  { archived, improveRootId }: { archived: boolean; improveRootId: string | null | undefined },
): boolean {
  return (
    row.rootId !== improveRootId && row.archived === archived && row.archivedAncestor === undefined
  );
}

/**
 * The Chats nav badge (FR-12): the open Chats rows that need the user, the same rows the page lists
 * with no search.
 */
export function chatsNeedsYouCount(
  rows: readonly (ChatsRowFields & Pick<ChatRow, "status">)[],
  improveRootId: string | null | undefined,
): number {
  return rows.filter(
    (row) => row.status.kind === "needs_you" && isChatsRow(row, { archived: false, improveRootId }),
  ).length;
}

/**
 * For each top archived row (archived, nothing archived above it), how many rows sit under it in
 * its put-away tree. A row's `archivedAncestor` is the nearest one, so the walk follows it up to
 * the top.
 */
export function foldedCounts(rows: readonly ChatRow[]): ReadonlyMap<string, number> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const topOf = (row: ChatRow): string => {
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

/** A branch is settled when it is completed or dropped. */
function isSettled(row: ChatRow): boolean {
  return row.lifecycle === "completed" || row.lifecycle === "dropped";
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
export function branchProgress(rows: readonly ChatRow[]): ReadonlyMap<string, BranchProgress> {
  const heads = new Set(rows.filter((row) => row.kind === "head").map((row) => row.id));
  const progress = new Map<string, BranchProgress>();
  for (const row of rows) {
    if (row.parentId === null || !heads.has(row.parentId) || row.kind === "head") continue;
    const current = progress.get(row.parentId) ?? { settled: 0, total: 0 };
    progress.set(row.parentId, {
      settled: current.settled + (isSettled(row) ? 1 : 0),
      total: current.total + 1,
    });
  }
  return progress;
}

/** The meta line's parts, dot-separated on screen (FR-C3). */
export function chatMeta(
  row: Pick<ChatRow, "messageCount" | "lastActivityAt">,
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
