import { isInOpenSession } from "@/features/sessions/session-rows";
import type { FsEntry, ProjectView } from "@pi-canopy/shared/projects/project";
import type { Shell } from "@pi-canopy/shared/shells/shell";
import type { NextRow } from "@pi-canopy/shared/sync/next-rows";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import fuzzysort from "fuzzysort";

/** A project with what is open in it. The lists are undefined until they load. */
export interface HomeProject {
  readonly project: ProjectView;
  readonly threads: readonly ChatRow[] | undefined;
  readonly shells: readonly Shell[] | undefined;
}

export type HomeRow =
  | {
      readonly kind: "waiting";
      readonly key: string;
      readonly next: NextRow;
      readonly project: ProjectView;
    }
  | { readonly kind: "project"; readonly key: string; readonly item: HomeProject }
  | { readonly kind: "folder"; readonly key: string; readonly entry: FsEntry };

export interface HomeSection {
  readonly label: string;
  readonly rows: readonly HomeRow[];
}

export interface OpenCounts {
  /** Open sessions with at least one agent. */
  readonly trees: number;
  /** Open sessions and shells. */
  readonly terminals: number;
}

export function openCounts({ threads = [], shells = [] }: Partial<HomeProject>): OpenCounts {
  const open = threads.filter((thread) => isInOpenSession(thread));
  const withAgents = new Set(
    open.filter((thread) => thread.id !== thread.rootId).map((thread) => thread.rootId),
  );
  const sessions = open.filter((thread) => thread.id === thread.rootId);
  return {
    trees: sessions.filter((session) => withAgents.has(session.id)).length,
    terminals: sessions.length + shells.length,
  };
}

/** The newest of the last visit and the last activity in an open session. */
export function lastActiveAt({ project, threads = [] }: HomeProject): number {
  return Math.max(project.lastUsedAt, ...threads.map((thread) => thread.lastActivityAt));
}

/** Groups that wait for the user's answer. Ready and failed work stays on the project's own page. */
const WAITS_FOR_YOU: ReadonlySet<NextRow["group"]> = new Set(["needs-you", "plan"]);

/** Every finished turn waits for you, so a busy day would push the projects off the screen. */
const MAX_WAITING = 3;

/**
 * The list on Home. Nothing typed: the newest sessions that wait for you, then the projects. With
 * text: every project and waiting session that matches it, then folders on disk that are not
 * projects yet.
 */
export function homeSections({
  text,
  projects,
  next,
  folders,
}: {
  text: string;
  projects: readonly HomeProject[];
  next: readonly NextRow[];
  folders: readonly FsEntry[];
}): HomeSection[] {
  const projectOfRoot = new Map(
    projects.flatMap(({ project, threads = [] }) =>
      threads.map((thread) => [thread.rootId, project] as const),
    ),
  );
  const waiting = next
    .flatMap((row): Extract<HomeRow, { kind: "waiting" }>[] => {
      const project = projectOfRoot.get(row.rootId);
      return project === undefined || !WAITS_FOR_YOU.has(row.group)
        ? []
        : [{ kind: "waiting", key: `waiting:${row.group}:${row.threadId}`, next: row, project }];
    })
    .toSorted((a, b) => b.next.lastActivityAt - a.next.lastActivityAt);
  const projectRows = projects.map((item): Extract<HomeRow, { kind: "project" }> => ({
    kind: "project",
    key: `project:${item.project.id}`,
    item,
  }));

  const typed = text.trim();
  if (typed === "") {
    return withRows([
      {
        label:
          waiting.length > MAX_WAITING
            ? `Your turn: ${MAX_WAITING} newest of ${waiting.length}`
            : "Your turn",
        rows: waiting.slice(0, MAX_WAITING),
      },
      { label: "Recent", rows: projectRows },
    ]);
  }
  const known = new Set(projects.map(({ project }) => project.path));
  return withRows([
    {
      label: "Projects",
      rows: matching(typed, projectRows, (row) => [row.item.project.name, row.item.project.path]),
    },
    { label: "Your turn", rows: matching(typed, waiting, (row) => [row.next.title]) },
    {
      label: "Folders",
      rows: folders
        .filter((entry) => !known.has(entry.path))
        .map((entry) => ({ kind: "folder", key: `folder:${entry.path}`, entry })),
    },
  ]);
}

const withRows = (sections: readonly HomeSection[]) =>
  sections.filter((section) => section.rows.length > 0);

function matching<Row>(
  text: string,
  rows: readonly Row[],
  textsOf: (row: Row) => readonly string[],
): Row[] {
  return rows
    .map((row) => ({
      row,
      score: Math.max(...textsOf(row).map((each) => fuzzysort.single(text, each)?.score ?? 0)),
    }))
    .filter(({ score }) => score >= 0.3)
    .toSorted((a, b) => b.score - a.score)
    .map(({ row }) => row);
}

/** `/Users/me/code/app` as `~/code/app`. */
export function shortPath(path: string, home: string | undefined): string {
  if (home === undefined || home === "/") return path;
  if (path === home) return "~";
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

export const plural = (count: number, one: string): string =>
  `${count} ${one}${count === 1 ? "" : "s"}`;
