/**
 * The `terminal_tabs` table: one row per Terminal tab, kept after the tab closes. Live state (the
 * session's status, who else holds its file) is not stored; `TerminalTabs` adds it.
 */
import type { SQLInputValue } from "node:sqlite";
import type { ProjectId, Ts } from "@pi-canopy/shared/keys";
import type { TerminalTabId } from "@pi-canopy/shared/terminal/terminal-tab";
import type { ModelRef } from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";
import type { Store } from "@/features/store/store";

export type TabRow = {
  readonly id: TerminalTabId;
  /** The create request, so a retry gets the same tab. */
  readonly requestId: string;
  readonly projectId: ProjectId;
  readonly cwd: string;
  /** Known once the host opened the session. */
  readonly sessionFile: string | undefined;
  /** The file came from History, so a `pi` in a terminal may be writing it. */
  readonly resumed: boolean;
  readonly title: string;
  readonly model: ModelRef | undefined;
  readonly thinking: string | undefined;
  readonly createdAt: Ts;
  readonly lastActiveAt: Ts;
  readonly closedAt: Ts | undefined;
};

const Row = z
  .object({
    id: z.string(),
    request_id: z.string(),
    project_id: z.string(),
    cwd: z.string(),
    session_file: z.string().nullable(),
    resumed: z.union([z.literal(0), z.literal(1)]),
    title: z.string(),
    model_provider: z.string().nullable(),
    model_id: z.string().nullable(),
    thinking: z.string().nullable(),
    created_at: z.int(),
    last_active_at: z.int(),
    closed_at: z.int().nullable(),
  })
  .transform((row): TabRow => ({
    id: row.id,
    requestId: row.request_id,
    projectId: row.project_id,
    cwd: row.cwd,
    sessionFile: row.session_file ?? undefined,
    resumed: row.resumed === 1,
    title: row.title,
    model:
      row.model_provider === null || row.model_id === null
        ? undefined
        : { provider: row.model_provider, id: row.model_id },
    thinking: row.thinking ?? undefined,
    createdAt: row.created_at,
    lastActiveAt: row.last_active_at,
    closedAt: row.closed_at ?? undefined,
  }));

/** A key that is present is written, `undefined` as null. */
export type TabUpdate = Partial<
  Pick<TabRow, "sessionFile" | "title" | "model" | "thinking" | "lastActiveAt" | "closedAt">
>;

export type TabRows = {
  get(id: TerminalTabId): TabRow | undefined;
  byRequest(requestId: string): TabRow | undefined;
  /** The project's open tabs, oldest first. */
  listOpen(projectId: ProjectId): TabRow[];
  /** Every project's open tabs, oldest first. */
  listAllOpen(): TabRow[];
  insert(tab: Omit<TabRow, "closedAt">): void;
  update(id: TerminalTabId, update: TabUpdate): void;
  /** For a tab that never opened. */
  remove(id: TerminalTabId): void;
};

export function createTabRows({ store }: { store: Store }): TabRows {
  const { db } = store;
  const one = (raw: unknown) => (raw === undefined ? undefined : Row.parse(raw));
  return {
    get: (id) => one(db.prepare("SELECT * FROM terminal_tabs WHERE id = ?").get(id)),
    byRequest: (requestId) =>
      one(db.prepare("SELECT * FROM terminal_tabs WHERE request_id = ?").get(requestId)),
    listOpen: (projectId) =>
      db
        .prepare(
          "SELECT * FROM terminal_tabs WHERE project_id = ? AND closed_at IS NULL ORDER BY seq",
        )
        .all(projectId)
        .map((raw) => Row.parse(raw)),
    listAllOpen: () =>
      db
        .prepare("SELECT * FROM terminal_tabs WHERE closed_at IS NULL ORDER BY seq")
        .all()
        .map((raw) => Row.parse(raw)),
    insert(tab) {
      db.prepare(
        `INSERT INTO terminal_tabs (id, request_id, project_id, cwd, session_file, resumed, title,
           model_provider, model_id, thinking, created_at, last_active_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        tab.id,
        tab.requestId,
        tab.projectId,
        tab.cwd,
        tab.sessionFile ?? null,
        tab.resumed ? 1 : 0,
        tab.title,
        tab.model?.provider ?? null,
        tab.model?.id ?? null,
        tab.thinking ?? null,
        tab.createdAt,
        tab.lastActiveAt,
      );
    },
    update(id, update) {
      const columns: [string, SQLInputValue][] = [];
      if ("sessionFile" in update) columns.push(["session_file", update.sessionFile ?? null]);
      if (update.title !== undefined) columns.push(["title", update.title]);
      if ("model" in update) {
        columns.push(["model_provider", update.model?.provider ?? null]);
        columns.push(["model_id", update.model?.id ?? null]);
      }
      if ("thinking" in update) columns.push(["thinking", update.thinking ?? null]);
      if (update.lastActiveAt !== undefined) columns.push(["last_active_at", update.lastActiveAt]);
      if ("closedAt" in update) columns.push(["closed_at", update.closedAt ?? null]);
      if (columns.length === 0) return;
      const sets = columns.map(([column]) => `${column} = ?`).join(", ");
      db.prepare(`UPDATE terminal_tabs SET ${sets} WHERE id = ?`).run(
        ...columns.map(([, value]) => value),
        id,
      );
    },
    remove(id) {
      db.prepare("DELETE FROM terminal_tabs WHERE id = ?").run(id);
    },
  };
}
