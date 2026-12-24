/** The shells canopy knows, in `canopy.sqlite`. What runs in them is tmux's to say (`tmux.ts`). */
import { randomUUID } from "node:crypto";
import {
  type ProjectId,
  ProjectIdSchema,
  type ThreadId,
  ThreadIdSchema,
} from "@pi-canopy/shared/keys";
import type { RequestId } from "@pi-canopy/shared/route";
import { type ShellId, ShellIdSchema } from "@pi-canopy/shared/shells/shell";
import { z } from "zod";
import type { Store } from "@/features/store/store";

const RowSchema = z
  .object({
    id: ShellIdSchema,
    project_id: ProjectIdSchema,
    thread_id: ThreadIdSchema.nullable(),
    title: z.string().nullable(),
    folder: z.string(),
  })
  .transform(({ project_id: projectId, thread_id: threadId, ...row }) => ({
    ...row,
    projectId,
    threadId,
  }));
export type ShellRecord = z.infer<typeof RowSchema>;

const ScreenRowSchema = z
  .object({ folder: z.string(), screen: z.string(), slept_at: z.number() })
  .transform(({ slept_at: sleptAt, ...row }) => ({ ...row, sleptAt }));
/** What a sleeping shell left: where it was, and its last lines. */
export type SavedScreen = z.infer<typeof ScreenRowSchema>;

const COLUMNS = "id, project_id, thread_id, title, folder";

export type ShellRecords = {
  get(id: string): ShellRecord | undefined;
  /** Oldest first. */
  ofProject(projectId: ProjectId): readonly ShellRecord[];
  /** The shells that start in exactly this folder. */
  inFolder(folder: string): readonly ShellRecord[];
  /** The same `requestId` again returns the shell the first call made. */
  create(input: {
    requestId: RequestId;
    projectId: ProjectId;
    threadId: ThreadId | null;
    folder: string;
  }): ShellRecord;
  /** A project's folder moved: its shells, and where the sleeping ones were in it. */
  moveFolder(args: { readonly from: string; readonly to: string }): void;
  rename(id: ShellId, title: string | null): void;
  remove(id: ShellId): void;
  /** Undefined for a shell that does not sleep. */
  screen(id: ShellId): SavedScreen | undefined;
  /** When each sleeping shell of the project fell asleep, in ms. */
  sleptAt(projectId: ProjectId): ReadonlyMap<string, number>;
  saveScreen(id: ShellId, screen: SavedScreen): void;
  dropScreen(id: ShellId): void;
};

const SleptRowSchema = z.object({ shell_id: z.string(), slept_at: z.number() });

export function createShellRecords({ store }: { store: Store }): ShellRecords {
  const { db } = store;
  const get: ShellRecords["get"] = (id) => {
    const row = db.prepare(`SELECT ${COLUMNS} FROM shells WHERE id = ?`).get(id);
    return row === undefined ? undefined : RowSchema.parse(row);
  };
  return {
    get,
    ofProject: (projectId) =>
      db
        .prepare(`SELECT ${COLUMNS} FROM shells WHERE project_id = ? ORDER BY created_at, rowid`)
        .all(projectId)
        .map((row) => RowSchema.parse(row)),
    inFolder: (folder) =>
      db
        .prepare(`SELECT ${COLUMNS} FROM shells WHERE folder = ?`)
        .all(folder)
        .map((row) => RowSchema.parse(row)),
    create({ requestId, projectId, threadId, folder }) {
      const row = db
        .prepare(
          `INSERT INTO shells (id, request_id, project_id, thread_id, folder, created_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (request_id) DO UPDATE SET request_id = excluded.request_id
             RETURNING ${COLUMNS}`,
        )
        .get(
          randomUUID().slice(0, 13),
          requestId,
          projectId,
          threadId,
          folder,
          new Date().toISOString(),
        );
      return RowSchema.parse(row);
    },
    moveFolder({ from, to }) {
      for (const table of ["shells", "shell_screens"]) {
        db.prepare(
          `UPDATE ${table} SET folder = :to || substr(folder, length(:from) + 1)
             WHERE folder = :from OR substr(folder, 1, length(:from) + 1) = :from || '/'`,
        ).run({ from, to });
      }
    },
    rename: (id, title) =>
      void db.prepare("UPDATE shells SET title = ? WHERE id = ?").run(title, id),
    remove: (id) => void db.prepare("DELETE FROM shells WHERE id = ?").run(id),
    screen(id) {
      const row = db
        .prepare("SELECT folder, screen, slept_at FROM shell_screens WHERE shell_id = ?")
        .get(id);
      return row === undefined ? undefined : ScreenRowSchema.parse(row);
    },
    sleptAt: (projectId) =>
      new Map(
        db
          .prepare(
            `SELECT shell_id, slept_at FROM shell_screens
               WHERE shell_id IN (SELECT id FROM shells WHERE project_id = ?)`,
          )
          .all(projectId)
          .map((row) => {
            const { shell_id: id, slept_at: sleptAt } = SleptRowSchema.parse(row);
            return [id, sleptAt];
          }),
      ),
    saveScreen: (id, { folder, screen, sleptAt }) =>
      void db
        .prepare(
          "INSERT OR REPLACE INTO shell_screens (shell_id, folder, screen, slept_at) VALUES (?, ?, ?, ?)",
        )
        .run(id, folder, screen, sleptAt),
    dropScreen: (id) => void db.prepare("DELETE FROM shell_screens WHERE shell_id = ?").run(id),
  };
}
