/** Writes Terminal tabs into a database the way the versions before sessions left them. */
import { join } from "node:path";
import type { Store } from "@/features/store/store";

export type OldTab = {
  id: string;
  projectId: string;
  cwd: string;
  /** Undefined: the tab never got a message. */
  savedId: string | undefined;
  resumed?: boolean;
  model?: { provider: string; id: string };
  thinking?: string;
  /** Default 200. */
  lastActiveAt?: number;
  closedAt?: number;
};

export function insertOldTab({ db }: Pick<Store, "db">, tab: OldTab): void {
  db.prepare(
    `INSERT INTO terminal_tabs (id, request_id, project_id, cwd, session_file, resumed, title,
       model_provider, model_id, thinking, created_at, last_active_at, closed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 100, ?, ?)`,
  ).run(
    tab.id,
    `req-${tab.id}`,
    tab.projectId,
    tab.cwd,
    tab.savedId === undefined ? null : join("/pi/sessions", tab.savedId),
    tab.resumed === true ? 1 : 0,
    `Tab ${tab.id}`,
    tab.model?.provider ?? null,
    tab.model?.id ?? null,
    tab.thinking ?? null,
    tab.lastActiveAt ?? 200,
    tab.closedAt ?? null,
  );
}

/** An open dialog of a tab. */
export function insertOldTabCard({ db }: Pick<Store, "db">, tabId: string): void {
  db.prepare(
    `INSERT INTO cards (id, tab_id, source_key, card, purpose, state, created_at)
     VALUES (?, ?, ?, '{}', '{}', 'open', 1)`,
  ).run(`card-${tabId}`, tabId, `dialog-${tabId}`);
}
