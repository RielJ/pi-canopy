import { type TreeEdge, treeEdges } from "@/features/graph/layout/tree";
import { NONE_STARTED, type StartedBy } from "@/features/threads/started-by";
import { statusTone, type StatusTone } from "@/features/threads/status-chip";
import type { Shell } from "@pi-canopy/shared/shells/shell";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";

/** What a level left of a row draws: a line that goes on to a later sibling, or nothing. */
export type Guide = "pass" | "none";

interface RowPlace {
  /** 0 for a session on its own, and for a shell of the project folder. */
  readonly depth: number;
  /** One per level between the top row and this row's own connector. */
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
  /** At any depth: a session that another one started is below its starter. */
  readonly isSession: boolean;
  /** `undefined` when nothing is below it. */
  readonly isOpen: boolean | undefined;
  /** What is right below it, like "Agents and sessions". Empty when nothing is. */
  readonly holds: string;
  /** Its own, or the most urgent one below it while it is folded (SE-5). */
  readonly tone: StatusTone;
  readonly note: { readonly text: string; readonly isUrgent: boolean } | undefined;
}

export type ListRow = SessionRow | ShellRow;

/**
 * A session with its visible agents, shells and the sessions it started, session first; or one shell
 * of the project folder.
 */
export interface SessionGroup {
  readonly id: string;
  readonly rows: readonly ListRow[];
  /** Pixels per level (`indentOf`). */
  readonly indent: number;
}

const MAX_INDENT = 20;
const MIN_INDENT = 8;
/** What all levels together may take from the titles, until each is at `MIN_INDENT`. */
const INDENT_ROOM = 120;

/** Work that follows work goes many levels deep, and a full step per level leaves no title. */
function indentOf(rows: readonly ListRow[]): number {
  const deepest = rows.reduce((depth, row) => Math.max(depth, row.depth), 1);
  return Math.max(MIN_INDENT, Math.min(MAX_INDENT, Math.floor(INDENT_ROOM / deepest)));
}

function holdsText(counts: Readonly<Record<"agents" | "shells" | "sessions", number>>): string {
  const names = Object.entries(counts).flatMap(([name, count]) => (count > 0 ? [name] : []));
  const text = [names.slice(0, -1).join(", "), ...names.slice(-1)].filter(Boolean).join(" and ");
  return text.charAt(0).toUpperCase() + text.slice(1);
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
 * The open sessions of a project with their agents nested below them (SE-3), in the graph's shape
 * (`treeEdges`): one that continues another is below it. `threads` are the open rows of
 * `GET /chats`. A session opens when it holds `currentId` or a session that was started
 * from it, an agent always, unless the user chose otherwise. Sessions with the newest activity
 * anywhere below them come first; agents keep the order they were made in, then come the shells, then
 * the started sessions. One whose starter is not listed stands on its own. A shell that is in no open
 * session comes last, on its own.
 */
export function sessionGroups(
  threads: readonly ChatRow[],
  {
    currentId,
    folds,
    shells = [],
    started = NONE_STARTED,
    isListed = () => true,
  }: {
    /** The thread or shell on screen. */
    currentId: string | undefined;
    folds: FoldChoices;
    shells?: readonly Shell[];
    /** Sessions shown below the thread that started them. */
    started?: StartedBy;
    /** Whether a session, or a shell on its own, is in this list. Its agents and shells go with it. */
    isListed?: (id: string) => boolean;
  },
): SessionGroup[] {
  const allOpen = threads.filter((thread) => isInOpenSession(thread));
  const allOpenIds = new Set(allOpen.map((thread) => thread.id));
  const open = allOpen.filter((thread) => isListed(thread.rootId));
  const byId = new Map(open.map((thread) => [thread.id, thread]));

  /** Where each row hangs. Only `hang` writes it, so it never holds a cycle. */
  const above = new Map<string, string>();
  const isAtOrBelow = (id: string, other: string): boolean => {
    for (let at: string | undefined = id; at !== undefined; at = above.get(at)) {
      if (at === other) return true;
    }
    return false;
  };
  const hang = (thread: ChatRow, parentId: string, rows: Map<string, ChatRow[]>) => {
    above.set(thread.id, parentId);
    const siblings = rows.get(parentId);
    if (siblings === undefined) rows.set(parentId, [thread]);
    else siblings.push(thread);
  };

  const links = open.flatMap((thread): TreeEdge[] => {
    if (thread.id === thread.rootId) return [];
    const link = (kind: TreeEdge["kind"], source: string): TreeEdge => ({
      id: `${kind}:${source}:${thread.id}`,
      kind,
      source,
      target: thread.id,
    });
    // An agent whose parent is put away still shows, at its session.
    const hasParent = thread.parentId !== null && byId.has(thread.parentId);
    return [
      link("parent", hasParent && thread.parentId !== null ? thread.parentId : thread.rootId),
      ...(thread.continues ?? []).map((id) => link("dependency", id)),
    ];
  });
  const parentOf = new Map(
    treeEdges({ nodes: open, edges: links }).map((edge) => [edge.target, edge.source]),
  );
  const agentsBelow = new Map<string, ChatRow[]>();
  for (const thread of open) {
    if (thread.id === thread.rootId) continue;
    // One in a cycle has no edge: it shows at its session too.
    hang(thread, parentOf.get(thread.id) ?? thread.rootId, agentsBelow);
  }
  const startedBelow = new Map<string, ChatRow[]>();
  const tops: ChatRow[] = [];
  for (const thread of open) {
    if (thread.id !== thread.rootId) continue;
    const starter = byId.get(started.get(thread.id) ?? "");
    if (starter === undefined || !byId.has(starter.rootId) || isAtOrBelow(starter.id, thread.id)) {
      tops.push(thread);
    } else {
      hang(thread, starter.id, startedBelow);
    }
  }

  const byAge = new Map(open.map((thread, index) => [thread.id, index]));
  for (const siblings of agentsBelow.values()) {
    siblings.sort(
      (a, b) =>
        (a.number ?? Infinity) - (b.number ?? Infinity) ||
        (byAge.get(a.id) ?? 0) - (byAge.get(b.id) ?? 0),
    );
  }

  const shellsOf = (id: string) => shells.filter((shell) => shell.threadId === id);

  const agentsOf = (id: string): ChatRow[] =>
    (agentsBelow.get(id) ?? []).flatMap((child) => [child, ...agentsOf(child.id)]);
  /** Agents, and started sessions with all that is below them. */
  const allBelow = (id: string): ChatRow[] =>
    [...(agentsBelow.get(id) ?? []), ...(startedBelow.get(id) ?? [])].flatMap((child) => [
      child,
      ...allBelow(child.id),
    ]);

  const visit = (thread: ChatRow, place: RowPlace): ListRow[] => {
    const children = agentsBelow.get(thread.id) ?? [];
    const ownShells = shellsOf(thread.id);
    const ownStarted = startedBelow.get(thread.id) ?? [];
    const agents = agentsOf(thread.id);
    const everyone = allBelow(thread.id);
    const isSession = thread.id === thread.rootId;
    const opensItself =
      !isSession ||
      everyone.some(({ id, rootId }) => id === rootId) ||
      [thread, ...everyone].some(
        ({ id }) => id === currentId || shellsOf(id).some((shell) => shell.id === currentId),
      );
    const count = children.length + ownShells.length + ownStarted.length;
    const isOpen = count === 0 ? undefined : (folds.get(thread.id) ?? opensItself);
    const tone = toneOf(isOpen === false ? mostUrgent(thread, everyone) : thread);
    const note =
      isSession && agents.length > 0
        ? { text: `${agents.filter(isDone).length}/${agents.length} done`, isUrgent: false }
        : statusNote(thread);
    const holds = holdsText({
      agents: children.length,
      shells: ownShells.length,
      sessions: ownStarted.length,
    });
    const row: SessionRow = {
      kind: "thread",
      thread,
      isSession,
      ...place,
      isOpen,
      holds,
      tone,
      note,
    };
    if (isOpen !== true) return [row];
    const guides: readonly Guide[] =
      place.depth === 0 ? [] : [...place.guides, place.isLast ? "none" : "pass"];
    const placeOf = (index: number): RowPlace => ({
      depth: place.depth + 1,
      guides,
      isLast: index === count - 1,
    });
    return [
      row,
      ...children.flatMap((child, index) => visit(child, placeOf(index))),
      ...ownShells.map((shell, index): ShellRow => ({
        kind: "shell",
        shell,
        ...placeOf(children.length + index),
      })),
      ...ownStarted.flatMap((session, index) =>
        visit(session, placeOf(children.length + ownShells.length + index)),
      ),
    ];
  };

  const newest = (root: ChatRow) =>
    Math.max(root.lastActivityAt, ...allBelow(root.id).map((thread) => thread.lastActivityAt));
  const sessions = tops
    .map((root) => ({ root, at: newest(root) }))
    .toSorted((a, b) => b.at - a.at)
    .map(({ root }): SessionGroup => {
      const rows = visit(root, { depth: 0, guides: [], isLast: true });
      return { id: root.id, rows, indent: indentOf(rows) };
    });
  const alone = shells
    .filter(({ id, threadId }) => (threadId === null || !allOpenIds.has(threadId)) && isListed(id))
    .map((shell): SessionGroup => ({
      id: shell.id,
      rows: [{ kind: "shell", shell, depth: 0, guides: [], isLast: true }],
      indent: MAX_INDENT,
    }));
  return [...sessions, ...alone];
}
