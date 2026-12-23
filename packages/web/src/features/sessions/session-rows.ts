import { statusTone, type StatusTone } from "@/features/threads/status-chip";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";

/** What a level left of a row draws: a line that goes on to a later sibling, or nothing. */
export type Guide = "pass" | "none";

/** One visible row of the session list: a session, or an agent below one. */
export interface SessionRow {
  readonly thread: ChatRow;
  /** 0 for a session. */
  readonly depth: number;
  /** One per level between the session and this row's own connector. */
  readonly guides: readonly Guide[];
  /** The last of its siblings: its connector ends there. */
  readonly isLast: boolean;
  /** `undefined` when nothing is below it. */
  readonly isOpen: boolean | undefined;
  /** Its own, or the most urgent one below it while it is folded (SE-5). */
  readonly tone: StatusTone;
  readonly note: { readonly text: string; readonly isUrgent: boolean } | undefined;
}

/** A session and its visible agents, session first. */
export interface SessionGroup {
  readonly id: string;
  readonly rows: readonly SessionRow[];
}

/** Whether the user opened or folded a row; a row they never touched is not in it. */
export type FoldChoices = ReadonlyMap<string, boolean>;

/** Higher wins on a folded row. */
const URGENCY: Record<StatusTone, number> = {
  neutral: 0,
  done: 0,
  running: 1,
  failed: 2,
  attention: 3,
};

/** Waking counts as running, as on the status chip. */
function toneOf(thread: ChatRow): StatusTone {
  return thread.sleep === "waking" ? "running" : statusTone(thread.status);
}

/** The thread whose state a row stands for while its agents are out of sight; `own` wins a tie. */
export function mostUrgent(own: ChatRow, below: readonly ChatRow[]): ChatRow {
  return below.reduce(
    (most, next) => (URGENCY[toneOf(next)] > URGENCY[toneOf(most)] ? next : most),
    own,
  );
}

/** Only what the status mark does not say by its shape: never "Working", "Done" or "Idle". */
function statusNote(thread: ChatRow): SessionRow["note"] {
  const tone = toneOf(thread);
  if (tone === "attention" || tone === "failed") {
    return { text: formatThreadStatus(thread.status), isUrgent: tone === "attention" };
  }
  if (tone !== "neutral" || thread.status.kind === "idle" || thread.status.kind === "archived") {
    return undefined;
  }
  return { text: formatThreadStatus(thread.status), isUrgent: false };
}

const isDone = (thread: ChatRow) =>
  thread.lifecycle === "completed" || thread.lifecycle === "dropped";

/** Whether `thread` is in an open session: not closed or put away, nor a chat of the Improve root. */
export function isInOpenSession(
  thread: Pick<ChatRow, "rootId" | "archived" | "archivedAncestor" | "closed">,
  hiddenRootId: string | null | undefined,
): boolean {
  return (
    thread.rootId !== hiddenRootId &&
    thread.closed === undefined &&
    !thread.archived &&
    thread.archivedAncestor === undefined
  );
}

/**
 * The open sessions of a project with their agents nested below them (SE-3). `threads` are the
 * open rows of `GET /chats`. A session opens when it holds `currentId`, an agent always, unless the
 * user chose otherwise. Sessions with the newest activity anywhere in them come first; agents keep
 * the order they were made in.
 */
export function sessionGroups(
  threads: readonly ChatRow[],
  {
    currentId,
    folds,
    hiddenRootId,
  }: {
    currentId: string | undefined;
    folds: FoldChoices;
    /** The Improve root: its chats are not sessions. */
    hiddenRootId: string | null | undefined;
  },
): SessionGroup[] {
  const open = threads.filter((thread) => isInOpenSession(thread, hiddenRootId));
  const ids = new Set(open.map((thread) => thread.id));
  const below = new Map<string, ChatRow[]>();
  for (const thread of open) {
    if (thread.id === thread.rootId) continue;
    // An agent whose parent is put away still shows, at its session.
    const parentId =
      thread.parentId !== null && ids.has(thread.parentId) ? thread.parentId : thread.rootId;
    const siblings = below.get(parentId);
    if (siblings === undefined) below.set(parentId, [thread]);
    else siblings.push(thread);
  }
  const byAge = new Map(open.map((thread, index) => [thread.id, index]));
  for (const siblings of below.values()) {
    siblings.sort(
      (a, b) =>
        a.shortId.localeCompare(b.shortId, undefined, { numeric: true }) ||
        (byAge.get(a.id) ?? 0) - (byAge.get(b.id) ?? 0),
    );
  }

  const descendants = (id: string): ChatRow[] =>
    (below.get(id) ?? []).flatMap((child) => [child, ...descendants(child.id)]);

  const visit = (
    thread: ChatRow,
    place: Pick<SessionRow, "depth" | "guides" | "isLast">,
  ): SessionRow[] => {
    const children = below.get(thread.id) ?? [];
    const agents = descendants(thread.id);
    const isSession = place.depth === 0;
    const holdsCurrent = thread.id === currentId || agents.some((agent) => agent.id === currentId);
    const isOpen =
      children.length === 0 ? undefined : (folds.get(thread.id) ?? (!isSession || holdsCurrent));
    const tone = toneOf(isOpen === false ? mostUrgent(thread, agents) : thread);
    const note =
      isSession && agents.length > 0
        ? { text: `${agents.filter(isDone).length}/${agents.length} done`, isUrgent: false }
        : statusNote(thread);
    const row: SessionRow = { thread, ...place, isOpen, tone, note };
    if (isOpen !== true) return [row];
    const guides: readonly Guide[] = isSession
      ? []
      : [...place.guides, place.isLast ? "none" : "pass"];
    return [
      row,
      ...children.flatMap((child, index) =>
        visit(child, { depth: place.depth + 1, guides, isLast: index === children.length - 1 }),
      ),
    ];
  };

  const newest = (root: ChatRow) =>
    Math.max(root.lastActivityAt, ...descendants(root.id).map((agent) => agent.lastActivityAt));
  return open
    .filter((thread) => thread.id === thread.rootId)
    .map((root) => ({ root, at: newest(root) }))
    .toSorted((a, b) => b.at - a.at)
    .map(({ root }) => ({
      id: root.id,
      rows: visit(root, { depth: 0, guides: [], isLast: true }),
    }));
}
