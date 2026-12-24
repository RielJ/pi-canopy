/**
 * The `worktrees` table (CP6c): one row per worktree core created, keyed by thread and kind. The
 * row is the marker that core made the folder and may remove it (CL-3).
 *
 * A row is *active* until it is removed (`removedAt`) or the folder is kept because a person
 * edited it (`keptReason`, CL-4). Creating a worktree again for a settled row reuses the row
 * (CL-6).
 */
import type { DatabaseSync } from "node:sqlite";
import type { ThreadId, TreeId, Ts } from "@pi-canopy/shared/keys";
import { z } from "zod";
import type { Store } from "@/features/store/store";

export const WorktreeKindSchema = z.enum(["scratch", "edit", "build"]);
/** `scratch`: a read-only Discuss folder. `edit`: a Discuss node's edits. `build`: a build node. */
export type WorktreeKind = z.infer<typeof WorktreeKindSchema>;

export type WorktreeRecord = {
  readonly threadId: ThreadId;
  readonly kind: WorktreeKind;
  readonly treeId: TreeId;
  readonly path: string;
  readonly repoPath: string;
  /** `null` for a scratch worktree, which is detached at `baseSha`. */
  readonly branch: string | null;
  readonly baseSha: string;
  readonly createdAt: Ts;
  /** The last time canopy changed or ran a command in the folder (CL-4). */
  readonly touchedAt: Ts;
  /** An edit worktree's edits reached their target (CL-2). */
  readonly landedAt: Ts | null;
  readonly removedAt: Ts | null;
  /** Why a folder was left in place after a settle; set once. */
  readonly keptReason: string | null;
};

export type NewWorktree = Pick<
  WorktreeRecord,
  "threadId" | "kind" | "treeId" | "path" | "repoPath" | "branch" | "baseSha"
> & { readonly at: Ts };

const RowSchema = z
  .object({
    thread_id: z.string(),
    kind: WorktreeKindSchema,
    tree_id: z.string(),
    path: z.string(),
    repo_path: z.string(),
    branch: z.string().nullable(),
    base_sha: z.string(),
    created_at: z.number(),
    touched_at: z.number(),
    landed_at: z.number().nullable(),
    removed_at: z.number().nullable(),
    kept_reason: z.string().nullable(),
  })
  .transform((row): WorktreeRecord => ({
    threadId: row.thread_id,
    kind: row.kind,
    treeId: row.tree_id,
    path: row.path,
    repoPath: row.repo_path,
    branch: row.branch,
    baseSha: row.base_sha,
    createdAt: row.created_at,
    touchedAt: row.touched_at,
    landedAt: row.landed_at,
    removedAt: row.removed_at,
    keptReason: row.kept_reason,
  }));

export interface WorktreeRecords {
  get(args: {
    readonly threadId: ThreadId;
    readonly kind: WorktreeKind;
  }): WorktreeRecord | undefined;
  /** Active rows only unless `all`. Oldest first. */
  list(args?: {
    readonly treeId?: TreeId;
    readonly threadId?: ThreadId;
    readonly all?: boolean;
  }): WorktreeRecord[];
  /** Inserts the row, or makes a settled one active again (CL-6). */
  activate(worktree: NewWorktree): WorktreeRecord;
  touch(args: { readonly threadId: ThreadId; readonly at: Ts }): void;
  markLanded(args: { readonly threadId: ThreadId; readonly at: Ts }): void;
  markRemoved(args: {
    readonly threadId: ThreadId;
    readonly kind: WorktreeKind;
    readonly at: Ts;
  }): void;
  markKept(args: {
    readonly threadId: ThreadId;
    readonly kind: WorktreeKind;
    readonly reason: string;
  }): void;
  /** The repo's folder moved. Settled rows follow it too: Reopen makes them active again. */
  moveRepo(args: { readonly from: string; readonly to: string }): void;
  /** What went wrong when the folder was made ready; null when nothing did. */
  setSetupProblem(args: {
    readonly threadId: ThreadId;
    readonly kind: WorktreeKind;
    readonly problem: string | null;
  }): void;
  /** By folder: a node can work in the worktree of a node above it. */
  setupProblemAt(path: string): string | null;
  /** Where the branch is cut when the worktree is made again after its branch was deleted. */
  setBase(args: {
    readonly threadId: ThreadId;
    readonly kind: WorktreeKind;
    readonly baseSha: string;
  }): void;
}

export function createWorktreeRecords({ store }: { store: Store }): WorktreeRecords {
  const db: DatabaseSync = store.db;
  const get: WorktreeRecords["get"] = ({ threadId, kind }) => {
    const row = db
      .prepare("SELECT * FROM worktrees WHERE thread_id = ? AND kind = ?")
      .get(threadId, kind);
    return row === undefined ? undefined : RowSchema.parse(row);
  };
  return {
    get,

    list({ treeId, threadId, all = false } = {}) {
      const where: string[] = [];
      const params: string[] = [];
      if (treeId !== undefined) {
        where.push("tree_id = ?");
        params.push(treeId);
      }
      if (threadId !== undefined) {
        where.push("thread_id = ?");
        params.push(threadId);
      }
      if (!all) where.push("removed_at IS NULL AND kept_reason IS NULL");
      const clause = where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`;
      return db
        .prepare(`SELECT * FROM worktrees ${clause} ORDER BY created_at, thread_id, kind`)
        .all(...params)
        .map((row) => RowSchema.parse(row));
    },

    activate(worktree) {
      return store.transaction(() => {
        const existing = get(worktree);
        if (existing === undefined) {
          db.prepare(
            `INSERT INTO worktrees (thread_id, kind, tree_id, path, repo_path, branch, base_sha,
               created_at, touched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            worktree.threadId,
            worktree.kind,
            worktree.treeId,
            worktree.path,
            worktree.repoPath,
            worktree.branch,
            worktree.baseSha,
            worktree.at,
            worktree.at,
          );
        } else {
          db.prepare(
            // A folder that is still there keeps its touch time, so a person's edit since is
            // not taken for canopy's (CL-4); a removed one is new.
            `UPDATE worktrees SET
               touched_at = CASE WHEN removed_at IS NULL THEN touched_at ELSE ? END,
               landed_at = CASE WHEN removed_at IS NULL THEN landed_at ELSE NULL END,
               removed_at = NULL, kept_reason = NULL
             WHERE thread_id = ? AND kind = ?`,
          ).run(worktree.at, worktree.threadId, worktree.kind);
        }
        const written = get(worktree);
        if (written === undefined) throw new Error(`worktree ${worktree.threadId} was not written`);
        return written;
      });
    },

    moveRepo: ({ from, to }) =>
      void db.prepare("UPDATE worktrees SET repo_path = ? WHERE repo_path = ?").run(to, from),

    touch({ threadId, at }) {
      db.prepare(
        "UPDATE worktrees SET touched_at = ? WHERE thread_id = ? AND removed_at IS NULL AND touched_at < ?",
      ).run(at, threadId, at);
    },

    markLanded({ threadId, at }) {
      db.prepare(
        // Landing is canopy's own act: what is in the folder now is the landed state, so only a
        // change after it is a person's (CL-4).
        `UPDATE worktrees SET landed_at = ?, touched_at = MAX(touched_at, ?)
         WHERE thread_id = ? AND kind = 'edit' AND removed_at IS NULL`,
      ).run(at, at, threadId);
    },

    markRemoved({ threadId, kind, at }) {
      db.prepare("UPDATE worktrees SET removed_at = ? WHERE thread_id = ? AND kind = ?").run(
        at,
        threadId,
        kind,
      );
    },

    setSetupProblem({ threadId, kind, problem }) {
      db.prepare("UPDATE worktrees SET setup_problem = ? WHERE thread_id = ? AND kind = ?").run(
        problem,
        threadId,
        kind,
      );
    },

    setupProblemAt(path) {
      const row = db
        .prepare("SELECT setup_problem FROM worktrees WHERE path = ? AND removed_at IS NULL")
        .get(path);
      return z
        .string()
        .nullable()
        .parse(row?.["setup_problem"] ?? null);
    },

    setBase({ threadId, kind, baseSha }) {
      db.prepare("UPDATE worktrees SET base_sha = ? WHERE thread_id = ? AND kind = ?").run(
        baseSha,
        threadId,
        kind,
      );
    },

    markKept({ threadId, kind, reason }) {
      db.prepare("UPDATE worktrees SET kept_reason = ? WHERE thread_id = ? AND kind = ?").run(
        reason,
        threadId,
        kind,
      );
    },
  };
}

/** The HEAD's worktree whose branch the tree's work lands on. Also once its folder is gone. */
export function featureWorktree(
  worktrees: Pick<WorktreeRecords, "list">,
  treeId: TreeId,
): (WorktreeRecord & { readonly branch: string }) | undefined {
  for (const record of worktrees.list({ treeId, threadId: treeId, all: true })) {
    const { branch } = record;
    if (branch !== null && record.kind !== "scratch") return { ...record, branch };
  }
  return undefined;
}
