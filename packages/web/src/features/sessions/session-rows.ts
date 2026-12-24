import { statusTone, type StatusTone } from "@/features/threads/status-chip";
import type { Shell } from "@pi-canopy/shared/shells/shell";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";

/** What a level left of a row draws: a line that goes on to a later sibling, or nothing. */
export type Guide = "pass" | "none";

interface RowPlace {
  /** 0 for a session, and for a shell of the project folder. */
  readonly depth: number;
  /** One per level between the session and this row's own connector. */
  readonly guides: readonly Guide[];
  /** The last of its siblings: its connector ends there. */
  readonly isLast: boolean;
}

/** A shell, below the session or agent whose folder it is in (SH-1). */
export interface ShellRow extends RowPlace {
  readonly kind: "shell";
  readonly shell: Shell;
}

/** One visible row of the session list: a session, or an agent below one. */
export interface SessionRow extends RowPlace {
  readonly kind: "thread";
  readonly thread: ChatRow;
  /** `undefined` when nothing is below it. */
  readonly isOpen: boolean | undefined;
  /** Its own, or the most urgent one below it while it is folded (SE-5). */
  readonly tone: StatusTone;
  readonly note: { readonly text: string; readonly isUrgent: boolean } | undefined;
}

export type ListRow = SessionRow | ShellRow;

/** A session with its visible agents and shells, session first; or one shell of the project folder. */
export interface SessionGroup {
  readonly id: string;
  readonly rows: readonly ListRow[];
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

/** Whether `thread` is in an open session: not closed or put away. */
export function isInOpenSession(
  thread: Pick<ChatRow, "archived" | "archivedAncestor" | "closed">,
): boolean {
  return thread.closed === undefined && !thread.archived && thread.archivedAncestor === undefined;
}

export interface Neighbours {
  readonly previous: SessionRow | undefined;
  readonly next: SessionRow | undefined;
}

/**
 * The rows above and below `threadId` in its session, as the list shows them with nothing folded:
 * the session itself is above its first agent. Undefined for a session with no agents, and for a
 * thread that is in no open session.
 */
export function neighboursOf(
  threads: readonly ChatRow[],
  threadId: string,
): Neighbours | undefined {
  const own = threads.find((thread) => thread.id === threadId);
  if (own === undefined) return undefined;
  const inSession = threads.filter((thread) => thread.rootId === own.rootId);
  const rows = sessionGroups(inSession, { currentId: threadId, folds: new Map() }).flatMap(
    (group) => group.rows.flatMap((row) => (row.kind === "thread" ? row : [])),
  );
  const index = rows.findIndex((row) => row.thread.id === threadId);
  if (index === -1 || rows.length < 2) return undefined;
  return { previous: index === 0 ? undefined : rows[index - 1], next: rows[index + 1] };
}

/**
 * The open sessions of a project with their agents nested below them (SE-3). `threads` are the
 * open rows of `GET /chats`. A session opens when it holds `currentId`, an agent always, unless the
 * user chose otherwise. Sessions with the newest activity anywhere in them come first; agents keep
 * the order they were made in, with the shells after them. A shell that is in no open session comes
 * last, on its own.
 */
export function sessionGroups(
  threads: readonly ChatRow[],
  {
    currentId,
    folds,
    shells = [],
  }: {
    /** The thread or shell on screen. */
    currentId: string | undefined;
    folds: FoldChoices;
    shells?: readonly Shell[];
  },
): SessionGroup[] {
  const open = threads.filter((thread) => isInOpenSession(thread));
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

  const shellsOf = (id: string) => shells.filter((shell) => shell.threadId === id);

  const descendants = (id: string): ChatRow[] =>
    (below.get(id) ?? []).flatMap((child) => [child, ...descendants(child.id)]);

  const visit = (thread: ChatRow, place: RowPlace): ListRow[] => {
    const children = below.get(thread.id) ?? [];
    const ownShells = shellsOf(thread.id);
    const agents = descendants(thread.id);
    const isSession = place.depth === 0;
    const holdsCurrent = [thread, ...agents].some(
      ({ id }) => id === currentId || shellsOf(id).some((shell) => shell.id === currentId),
    );
    const count = children.length + ownShells.length;
    const isOpen = count === 0 ? undefined : (folds.get(thread.id) ?? (!isSession || holdsCurrent));
    const tone = toneOf(isOpen === false ? mostUrgent(thread, agents) : thread);
    const note =
      isSession && agents.length > 0
        ? { text: `${agents.filter(isDone).length}/${agents.length} done`, isUrgent: false }
        : statusNote(thread);
    const row: SessionRow = { kind: "thread", thread, ...place, isOpen, tone, note };
    if (isOpen !== true) return [row];
    const guides: readonly Guide[] = isSession
      ? []
      : [...place.guides, place.isLast ? "none" : "pass"];
    return [
      row,
      ...children.flatMap((child, index) =>
        visit(child, { depth: place.depth + 1, guides, isLast: index === count - 1 }),
      ),
      ...ownShells.map((shell, index): ShellRow => ({
        kind: "shell",
        shell,
        depth: place.depth + 1,
        guides,
        isLast: children.length + index === count - 1,
      })),
    ];
  };

  const newest = (root: ChatRow) =>
    Math.max(root.lastActivityAt, ...descendants(root.id).map((agent) => agent.lastActivityAt));
  const sessions = open
    .filter((thread) => thread.id === thread.rootId)
    .map((root) => ({ root, at: newest(root) }))
    .toSorted((a, b) => b.at - a.at)
    .map(({ root }) => ({
      id: root.id,
      rows: visit(root, { depth: 0, guides: [], isLast: true }),
    }));
  const alone = shells
    .filter(({ threadId }) => threadId === null || !ids.has(threadId))
    .map((shell): SessionGroup => ({
      id: shell.id,
      rows: [{ kind: "shell", shell, depth: 0, guides: [], isLast: true }],
    }));
  return [...sessions, ...alone];
}
