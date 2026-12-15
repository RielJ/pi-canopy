/**
 * The `terminal_tabs` table: one row per Terminal tab, kept after the tab closes so History can
 * show it. Live state (the session's status) is not stored; `TerminalTabs` adds it.
 */
import type { SQLInputValue } from "node:sqlite";
import {
  type ModelRef,
  type ThinkingLevel,
  ThinkingLevelSchema,
} from "@pi-canopy/shared/threads/run-settings";
import { z } from "zod";
import type { Store } from "@/features/store/open-store";

export interface TabRow {
  /** The rowid: the tab's conversation number in its thread view. */
  n: number;
  id: string;
  requestId: string;
  projectId: string;
  cwd: string;
  sessionFile: string | undefined;
  /** The tab opened a session file it did not create (History): each open checks for a terminal `pi`. */
  resumed: boolean;
  title: string;
  model: ModelRef | undefined;
  thinking: ThinkingLevel | undefined;
  createdAt: number;
  lastActiveAt: number;
  closedAt: number | undefined;
}

const Row = z.object({
  n: z.int(),
  id: z.string(),
  request_id: z.string(),
  project_id: z.string(),
  cwd: z.string(),
  session_file: z.string().nullable(),
  resumed: z.union([z.literal(0), z.literal(1)]),
  title: z.string(),
  model_provider: z.string().nullable(),
  model_id: z.string().nullable(),
  thinking: ThinkingLevelSchema.nullable(),
  created_at: z.int(),
  last_active_at: z.int(),
  closed_at: z.int().nullable(),
});

function toTab(raw: unknown): TabRow {
  const row = Row.parse(raw);
  return {
    n: row.n,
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
  };
}

const COLUMNS = "rowid AS n, *";

export type TabUpdate = Partial<
  Pick<TabRow, "sessionFile" | "title" | "model" | "thinking" | "lastActiveAt" | "closedAt">
>;

export class TabRows {
  constructor(private readonly store: Store) {}

  get(id: string): TabRow | undefined {
    const row = this.store.db.prepare(`SELECT ${COLUMNS} FROM terminal_tabs WHERE id = ?`).get(id);
    return row === undefined ? undefined : toTab(row);
  }

  byRequest(requestId: string): TabRow | undefined {
    const row = this.store.db
      .prepare(`SELECT ${COLUMNS} FROM terminal_tabs WHERE request_id = ?`)
      .get(requestId);
    return row === undefined ? undefined : toTab(row);
  }

  /** The project's open tabs, oldest first. */
  listOpen(projectId: string): TabRow[] {
    return this.store.db
      .prepare(
        `SELECT ${COLUMNS} FROM terminal_tabs WHERE project_id = ? AND closed_at IS NULL ORDER BY created_at, rowid`,
      )
      .all(projectId)
      .map(toTab);
  }

  insert(tab: Omit<TabRow, "n" | "closedAt">): TabRow {
    return this.store.transaction((tx) => {
      tx.db
        .prepare(
          `INSERT INTO terminal_tabs (id, request_id, project_id, cwd, session_file, resumed,
             title, model_provider, model_id, thinking, created_at, last_active_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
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
      tx.changed({ table: "terminal_tabs", key: tab.id, op: "insert" });
      const row = this.get(tab.id);
      if (row === undefined) throw new Error(`terminal tab ${tab.id} vanished after insert`);
      return row;
    });
  }

  update(id: string, update: TabUpdate): void {
    const sets: string[] = [];
    const values: SQLInputValue[] = [];
    const set = (column: string, value: SQLInputValue) => {
      sets.push(`${column} = ?`);
      values.push(value);
    };
    if ("sessionFile" in update) set("session_file", update.sessionFile ?? null);
    if (update.title !== undefined) set("title", update.title);
    if ("model" in update) {
      set("model_provider", update.model?.provider ?? null);
      set("model_id", update.model?.id ?? null);
    }
    if ("thinking" in update) set("thinking", update.thinking ?? null);
    if (update.lastActiveAt !== undefined) set("last_active_at", update.lastActiveAt);
    if ("closedAt" in update) set("closed_at", update.closedAt ?? null);
    if (sets.length === 0) return;
    this.store.transaction((tx) => {
      tx.db.prepare(`UPDATE terminal_tabs SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
      tx.changed({ table: "terminal_tabs", key: id, op: "update" });
    });
  }
}
