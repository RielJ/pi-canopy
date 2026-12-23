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

const COLUMNS = "id, project_id, thread_id, title, folder";

export type ShellRecords = {
  get(id: string): ShellRecord | undefined;
  /** Oldest first. */
  ofProject(projectId: ProjectId): readonly ShellRecord[];
  /** The same `requestId` again returns the shell the first call made. */
  create(input: {
    requestId: RequestId;
    projectId: ProjectId;
    threadId: ThreadId | null;
    folder: string;
  }): ShellRecord;
  rename(id: ShellId, title: string | null): void;
  remove(id: ShellId): void;
};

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
    rename: (id, title) =>
      void db.prepare("UPDATE shells SET title = ? WHERE id = ?").run(title, id),
    remove: (id) => void db.prepare("DELETE FROM shells WHERE id = ?").run(id),
  };
}
