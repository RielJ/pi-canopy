/**
 * What Close left behind (CP6c): the `tree_closes` row while a tree is closed (its request id,
 * every WIP commit it made, the worktrees it could not remove) and the `tree_reopens` row, the
 * last Reopen's request id. Both exist so the same `requestId` again is answered, not refused.
 */
import type { DatabaseSync } from "node:sqlite";
import { WipCommitSchema, WorktreeFailureSchema } from "@pi-canopy/shared/tree/tree-requests";
import type { TreeId } from "@pi-canopy/shared/keys";
import { z } from "zod";
import type { Store } from "@/features/store/store";

export type TreeCloseRecord = {
  readonly requestId: string;
  readonly wipCommits: readonly z.infer<typeof WipCommitSchema>[];
  readonly worktreeFailures: readonly z.infer<typeof WorktreeFailureSchema>[];
};

const jsonOf = <T extends z.ZodType>(schema: T) =>
  z
    .string()
    .transform((text): unknown => JSON.parse(text))
    .pipe(schema);

const CloseRowSchema = z
  .object({
    request_id: z.string(),
    wip_commits: jsonOf(z.array(WipCommitSchema)),
    worktree_failures: jsonOf(z.array(WorktreeFailureSchema)),
  })
  .transform((row): TreeCloseRecord => ({
    requestId: row.request_id,
    wipCommits: row.wip_commits,
    worktreeFailures: row.worktree_failures,
  }));

export interface TreeCloseRecords {
  get(treeId: TreeId): TreeCloseRecord | undefined;
  save(args: { readonly treeId: TreeId; readonly record: TreeCloseRecord }): void;
  remove(treeId: TreeId): void;
  lastReopen(treeId: TreeId): string | undefined;
  saveReopen(args: { readonly treeId: TreeId; readonly requestId: string }): void;
  clearReopen(treeId: TreeId): void;
}

export function createTreeCloseRecords({ store }: { store: Store }): TreeCloseRecords {
  const db: DatabaseSync = store.db;
  return {
    get(treeId) {
      const row = db.prepare("SELECT * FROM tree_closes WHERE tree_id = ?").get(treeId);
      return row === undefined ? undefined : CloseRowSchema.parse(row);
    },
    save({ treeId, record }) {
      db.prepare(
        `INSERT INTO tree_closes (tree_id, request_id, wip_commits, worktree_failures)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(tree_id) DO UPDATE SET request_id = excluded.request_id,
           wip_commits = excluded.wip_commits, worktree_failures = excluded.worktree_failures`,
      ).run(
        treeId,
        record.requestId,
        JSON.stringify(record.wipCommits),
        JSON.stringify(record.worktreeFailures),
      );
    },
    remove(treeId) {
      db.prepare("DELETE FROM tree_closes WHERE tree_id = ?").run(treeId);
    },
    lastReopen(treeId) {
      const row = db.prepare("SELECT request_id FROM tree_reopens WHERE tree_id = ?").get(treeId);
      return row === undefined
        ? undefined
        : z.object({ request_id: z.string() }).parse(row).request_id;
    },
    saveReopen({ treeId, requestId }) {
      db.prepare(
        `INSERT INTO tree_reopens (tree_id, request_id) VALUES (?, ?)
         ON CONFLICT(tree_id) DO UPDATE SET request_id = excluded.request_id`,
      ).run(treeId, requestId);
    },
    clearReopen(treeId) {
      db.prepare("DELETE FROM tree_reopens WHERE tree_id = ?").run(treeId);
    },
  };
}
