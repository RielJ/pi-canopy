/** The `splits` table: the Split with AI of a node that runs or failed. A node has at most one. */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { type SplitRequest, SplitRequestSchema } from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";
import type { Store } from "@/features/store/store";

export type SplitRecord = {
  readonly threadId: ThreadId;
  readonly request: SplitRequest;
  /** The row the split reads up to, where its card sits. */
  readonly anchor: string;
  /** Null while it runs. */
  readonly error: string | null;
};

export interface SplitRecords {
  get(threadId: ThreadId): SplitRecord | undefined;
  running(): SplitRecord[];
  /** Replaces the node's last split. */
  save(split: SplitRecord): void;
  remove(threadId: ThreadId): void;
}

const RowSchema = z
  .object({
    thread_id: z.string(),
    request: z.string(),
    anchor: z.string(),
    error: z.string().nullable(),
  })
  .transform((row): SplitRecord => ({
    threadId: row.thread_id,
    request: SplitRequestSchema.parse(JSON.parse(row.request)),
    anchor: row.anchor,
    error: row.error,
  }));

export function createSplitRecords({ store: { db } }: { store: Pick<Store, "db"> }): SplitRecords {
  return {
    get(threadId) {
      const row = db.prepare("SELECT * FROM splits WHERE thread_id = ?").get(threadId);
      return row === undefined ? undefined : RowSchema.parse(row);
    },
    running: () =>
      db
        .prepare("SELECT * FROM splits WHERE error IS NULL")
        .all()
        .map((row) => RowSchema.parse(row)),
    save({ threadId, request, anchor, error }) {
      db.prepare(
        `INSERT INTO splits (thread_id, request, anchor, error) VALUES (?, ?, ?, ?)
         ON CONFLICT (thread_id) DO UPDATE SET
           request = excluded.request, anchor = excluded.anchor, error = excluded.error`,
      ).run(threadId, JSON.stringify(request), anchor, error);
    },
    remove(threadId) {
      db.prepare("DELETE FROM splits WHERE thread_id = ?").run(threadId);
    },
  };
}
