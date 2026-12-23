import { formatRelativeTime } from "@/features/chat-list/relative-time";
import { matchesFilter } from "@/features/graph/filter/filter";
import { mostUrgent } from "@/features/sessions/session-rows";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import type { SavedSessionView } from "@pi-canopy/shared/tree/saved-sessions";
import { z } from "zod";

export interface AllSessionsSearch {
  readonly q?: string;
  readonly archived?: true;
}

/** A bad value drops that one param instead of failing the route. */
const AllSessionsSearchSchema = z.object({
  q: z.string().optional().catch(undefined),
  archived: z
    .preprocess((value) => (value === "true" ? true : value), z.literal(true))
    .optional()
    .catch(undefined),
});

export function validateAllSessionsSearch(search: Record<string, unknown>): AllSessionsSearch {
  const { q, archived } = AllSessionsSearchSchema.parse(search);
  // Every key, even when undefined: the router spreads this over the raw params.
  return { q, archived };
}

/** One row of All sessions: a session, or in Archived also an agent put away on its own. */
export interface ListedSession {
  readonly thread: ChatRow;
  /** The session or the agent whose status the row shows: the most urgent (SE-5). */
  readonly shown: ChatRow;
  readonly agentCount: number;
  readonly doneCount: number;
  /** The newest activity anywhere in it. */
  readonly lastActivityAt: number;
}

const isDone = (thread: ChatRow) =>
  thread.lifecycle === "completed" || thread.lifecycle === "dropped";

/** The put-away row that `thread` sits under, or itself. */
function topArchived(thread: ChatRow, byId: ReadonlyMap<string, ChatRow>): string {
  const seen = new Set<string>();
  let current = thread;
  while (current.archivedAncestor !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    const above = byId.get(current.archivedAncestor.id);
    if (above === undefined) return current.archivedAncestor.id;
    current = above;
  }
  return current.id;
}

/**
 * All sessions: one row per session, newest activity first. The search matches a session by its own
 * title or by an agent's. `archived` lists what was put away instead, each as its top row.
 */
export function listedSessions(
  threads: readonly ChatRow[],
  {
    q,
    archived,
    hiddenRootId,
  }: {
    q: string | undefined;
    archived: boolean;
    /** The Improve root: its chats are not sessions. */
    hiddenRootId: string | null | undefined;
  },
): ListedSession[] {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const agents = new Map<string, ChatRow[]>();
  const tops: ChatRow[] = [];
  for (const thread of threads) {
    if (thread.rootId === hiddenRootId) continue;
    const isPutAway = thread.archived || thread.archivedAncestor !== undefined;
    if (isPutAway !== archived) continue;
    const topId = archived ? topArchived(thread, byId) : thread.rootId;
    if (topId === thread.id) {
      tops.push(thread);
      continue;
    }
    const group = agents.get(topId);
    if (group === undefined) agents.set(topId, [thread]);
    else group.push(thread);
  }
  return tops
    .map((thread) => ({ thread, below: agents.get(thread.id) ?? [] }))
    .filter(({ thread, below }) => [thread, ...below].some((each) => matchesFilter(each, { q })))
    .map(({ thread, below }) => ({
      thread,
      shown: archived ? thread : mostUrgent(thread, below),
      agentCount: below.length,
      doneCount: below.filter(isDone).length,
      lastActivityAt: Math.max(
        thread.lastActivityAt,
        ...below.map((agent) => agent.lastActivityAt),
      ),
    }))
    .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt);
}

const messages = (count: number) => `${count} ${count === 1 ? "message" : "messages"}`;

export const agentsLabel = (count: number) => `${count} ${count === 1 ? "agent" : "agents"}`;

/** The meta line's parts, dot-separated on screen. */
export function sessionMeta(session: ListedSession, now: number): string[] {
  return [
    ...(session.agentCount === 0 ? [] : [`${session.doneCount} done`]),
    messages(session.thread.messageCount),
    formatRelativeTime(session.lastActivityAt, now),
  ];
}

/** pi's name for a saved session, else its first message. */
export function savedTitle(saved: SavedSessionView): string {
  return saved.name ?? (saved.firstMessage.trim() || "Empty session");
}

/** The sessions pi saved that canopy has no session for yet, newest first as the server sends them. */
export function listedSaved(
  saved: readonly SavedSessionView[],
  q: string | undefined,
): SavedSessionView[] {
  const words = (q ?? "").toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return saved.filter((session) => {
    if (session.threadId !== undefined) return false;
    const title = savedTitle(session).toLocaleLowerCase();
    return words.every((word) => title.includes(word));
  });
}

export function savedMeta(saved: SavedSessionView, now: number): string[] {
  return [messages(saved.messageCount), formatRelativeTime(saved.modifiedAt, now)];
}
