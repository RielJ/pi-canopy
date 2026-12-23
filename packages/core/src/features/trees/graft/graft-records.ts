/**
 * The `grafts` table (CP6c): where a tree's feature branch stands against its base branch. One row
 * per tree. The squash record is written before base moves, so a restart between the move and the
 * `merged` write still knows the commit and the branches a later cleanup may delete.
 */
import type { DatabaseSync } from "node:sqlite";
import type { TreeId, Ts } from "@pi-canopy/shared/keys";
import { z } from "zod";
import type { Store } from "@/features/store/store";
import type { SquashRecord } from "./graft-git";

export const GraftStateSchema = z.enum(["pending", "conflict", "merged"]);
/** `pending`: a squash commit exists but base may not have moved. */
export type GraftState = z.infer<typeof GraftStateSchema>;

export type GraftRecord = {
  readonly treeId: TreeId;
  readonly state: GraftState;
  /** `conflict` only. */
  readonly conflictFiles: readonly string[];
  readonly squash: SquashRecord | undefined;
  /** The user's choice at the Clean up offer. Absent: still open. */
  readonly cleanup?: "done" | "kept" | undefined;
  readonly updatedAt: Ts;
};

const jsonOf = <T extends z.ZodType>(schema: T) =>
  z
    .string()
    .transform((text): unknown => JSON.parse(text))
    .pipe(schema);

const RowSchema = z
  .object({
    tree_id: z.string(),
    state: GraftStateSchema,
    conflict_files: jsonOf(z.array(z.string())),
    squash_commit: z.string().nullable(),
    squash_branches: jsonOf(z.record(z.string(), z.string())),
    cleanup: z.enum(["done", "kept"]).nullable(),
    updated_at: z.number(),
  })
  .transform((row): GraftRecord => ({
    treeId: row.tree_id,
    state: row.state,
    conflictFiles: row.conflict_files,
    squash:
      row.squash_commit === null
        ? undefined
        : { commit: row.squash_commit, branches: row.squash_branches },
    cleanup: row.cleanup ?? undefined,
    updatedAt: row.updated_at,
  }));

export interface GraftRecords {
  get(treeId: TreeId): GraftRecord | undefined;
  save(record: GraftRecord): void;
}

export function createGraftRecords({ store }: { store: Store }): GraftRecords {
  const db: DatabaseSync = store.db;
  return {
    get(treeId) {
      const row = db.prepare("SELECT * FROM grafts WHERE tree_id = ?").get(treeId);
      return row === undefined ? undefined : RowSchema.parse(row);
    },
    save(record) {
      db.prepare(
        `INSERT INTO grafts (tree_id, state, conflict_files, squash_commit, squash_branches,
           cleanup, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tree_id) DO UPDATE SET state = excluded.state,
           conflict_files = excluded.conflict_files, squash_commit = excluded.squash_commit,
           squash_branches = excluded.squash_branches, cleanup = excluded.cleanup,
           updated_at = excluded.updated_at`,
      ).run(
        record.treeId,
        record.state,
        JSON.stringify(record.conflictFiles),
        record.squash?.commit ?? null,
        JSON.stringify(record.squash?.branches ?? {}),
        record.cleanup ?? null,
        record.updatedAt,
      );
    },
  };
}
