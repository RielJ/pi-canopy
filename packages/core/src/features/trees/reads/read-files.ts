/**
 * The files each node read or edited, and which of them changed under it since (pi-kit NO-1 to
 * NO-6). The node is told once per change, in a block before its next message; nothing else it
 * already read is touched, so its prompt cache stays.
 *
 * How a change is found depends on the folder the node reads from:
 *
 * - Another node's worktree, or the project's checkout: the files that differ between the commit it
 *   read them at and the folder's commit now.
 * - Its own worktree: its own commits move that branch too, and it knows those. Others' work gets
 *   there only when canopy lands a child on it or merges the branch above into it, so the landing
 *   says which files those moves changed (`moved`). What it read before it had the worktree is
 *   compared with the commit the worktree was cut from.
 *
 * Only commits count: an edit another node has not committed yet gives no notice.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ToolCallView, ToolKind } from "@pi-canopy/shared/transcript/transcript-parts";
import type { Logger } from "pino";
import { z } from "zod";
import type { Store } from "@/features/store/store";
import { describeFailure, runGit } from "@/lib/git/run-git";
import { changedFilesText } from "../messages/changed-files-text";
import type { Rider } from "../owns/owns-check";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { folderOwner, ownWorktree } from "../sessions/node-folders";
import { commitOf } from "../worktrees/worktree-git";
import type { Worktrees } from "../worktrees/worktrees";

/** Git gets this long, so a slow repository does not hold up a message. */
const CHECK_TIMEOUT_MS = 10_000;

const READ_KINDS: ReadonlySet<ToolKind> = new Set(["read", "search", "edit", "write"]);

const ReadRowSchema = z.object({
  path: z.string(),
  commit_sha: z.string(),
  is_changed: z.number().transform((value) => value === 1),
  landed_by: z.string().nullable(),
});
type ReadRow = z.infer<typeof ReadRowSchema>;

export interface ReadFiles {
  /** A finished call of the node. Its paths are saved with the commit its folder is at. */
  called(threadId: ThreadId, call: Pick<ToolCallView, "kind" | "paths" | "status">): void;
  /** Canopy brought others' changes to `files` onto the branch of `ownerId`'s worktree. */
  moved(move: {
    readonly ownerId: ThreadId;
    readonly files: readonly string[];
    /** The node whose work it is. Absent: more than one can have made it. */
    readonly landedBy?: ThreadId;
  }): void;
  /** What the node has not been told yet. Never rejects. */
  riderFor(threadId: ThreadId): Promise<Rider | undefined>;
  /** A fork has read what its source read. */
  copy(args: { readonly from: ThreadId; readonly to: ThreadId }): void;
}

export function createReadFiles({
  store,
  records,
  worktrees,
  log,
}: {
  store: Store;
  records: Pick<ThreadRecords, "getThread" | "getTree" | "listThreads">;
  worktrees: Pick<Worktrees, "recordOf">;
  log: Logger;
}): ReadFiles {
  const { db } = store;
  /** The saves of each node that still run, so a message sent right after a read waits for them. */
  const saving = new Map<ThreadId, Promise<void>>();

  function folderOf(thread: ThreadRecord): string | undefined {
    const owner = folderOwner(thread, records);
    if (owner !== undefined) return owner.worktreePath ?? undefined;
    return records.getTree(thread.treeId)?.repo.path;
  }

  async function save(threadId: ThreadId, paths: readonly string[]): Promise<void> {
    const thread = records.getThread(threadId);
    const cwd = thread === undefined ? undefined : folderOf(thread);
    if (cwd === undefined) return;
    const commit = await commitOf(cwd, "HEAD");
    // The node can be deleted while git runs.
    if (commit === undefined || records.getThread(threadId) === undefined) return;
    const upsert = db.prepare(
      `INSERT INTO read_files (thread_id, path, commit_sha) VALUES (?, ?, ?)
         ON CONFLICT (thread_id, path) DO UPDATE
         SET commit_sha = excluded.commit_sha, is_changed = 0, landed_by = NULL`,
    );
    store.transaction(() => {
      for (const path of paths) upsert.run(threadId, path, commit);
    });
  }

  const rowsOf = (threadId: ThreadId): ReadRow[] =>
    db
      .prepare(
        `SELECT path, commit_sha, is_changed, landed_by FROM read_files
           WHERE thread_id = ? ORDER BY path`,
      )
      .all(threadId)
      .map((row) => ReadRowSchema.parse(row));

  /** Where the node's reads are compared with, and whether only older commits count. */
  async function tipFor(
    thread: ThreadRecord,
  ): Promise<{ readonly cwd: string; readonly tip: string; readonly isOwn: boolean } | undefined> {
    const kind = ownWorktree(thread);
    const cwd = folderOf(thread);
    if (cwd === undefined) return undefined;
    const tip =
      kind === null
        ? await commitOf(cwd, "HEAD")
        : worktrees.recordOf({ threadId: thread.id, kind })?.baseSha;
    return tip === undefined ? undefined : { cwd, tip, isOwn: kind !== null };
  }

  async function changedSince(args: {
    readonly cwd: string;
    readonly commit: string;
    readonly tip: string;
    readonly signal: AbortSignal;
  }): Promise<ReadonlySet<string>> {
    const { cwd, commit, tip, signal } = args;
    // `--relative`: the paths of a call are relative to the folder the node runs in.
    const diff = ["diff", "--name-only", "--no-renames", "--relative", "-z", commit, tip, "--"];
    const result = await runGit({ cwd, args: diff, signal });
    if (result.kind !== "ok") throw new Error(describeFailure(diff, result));
    return new Set(result.stdout.split("\0"));
  }

  async function changedReads(thread: ThreadRecord): Promise<Rider | undefined> {
    const rows = rowsOf(thread.id);
    if (rows.length === 0) return undefined;
    const at = await tipFor(thread);
    if (at === undefined) return undefined;
    const { cwd, tip, isOwn } = at;
    const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
    const changed = new Set(rows.filter((row) => row.is_changed).map((row) => row.path));
    const forward = db.prepare(
      `UPDATE read_files SET commit_sha = ?
         WHERE thread_id = ? AND path = ? AND commit_sha = ? AND is_changed = 0`,
    );
    for (const commit of new Set(rows.map((row) => row.commit_sha))) {
      if (commit === tip) continue;
      if (isOwn) {
        const older = await runGit({
          cwd,
          args: ["merge-base", "--is-ancestor", commit, tip],
          signal,
        });
        if (older.kind !== "ok") continue;
      }
      const files = await changedSince({ cwd, commit, tip, signal });
      for (const row of rows) {
        if (row.commit_sha !== commit) continue;
        if (files.has(row.path)) changed.add(row.path);
        // The same text at both commits: the next check starts from the newer one.
        else forward.run(tip, thread.id, row.path, commit);
      }
    }
    if (changed.size === 0) return undefined;
    const told = rows.filter((row) => changed.has(row.path));
    return {
      text: changedFilesText(
        told.map(({ path, landed_by: by }) => {
          const node = by === null ? undefined : records.getThread(by);
          return node === undefined
            ? { path }
            : { path, landedBy: { id: node.id, title: node.title } };
        }),
      ),
      delivered() {
        const settle = db.prepare(
          `UPDATE read_files SET commit_sha = ?, is_changed = 0, landed_by = NULL
             WHERE thread_id = ? AND path = ?`,
        );
        for (const { path } of told) settle.run(tip, thread.id, path);
      },
    };
  }

  return {
    called(threadId, { kind, paths, status }) {
      if (status !== "done" || paths.length === 0 || !READ_KINDS.has(kind)) return;
      const next = (saving.get(threadId) ?? Promise.resolve())
        .then(() => save(threadId, paths))
        .catch((err: unknown) => log.warn({ err, threadId }, "saving a node's reads failed"))
        .finally(() => {
          if (saving.get(threadId) === next) saving.delete(threadId);
        });
      saving.set(threadId, next);
    },
    moved({ ownerId, files, landedBy }) {
      const owner = records.getThread(ownerId);
      if (owner === undefined || files.length === 0) return;
      const readers = records
        .listThreads({ treeId: owner.treeId, archived: true })
        .filter((thread) => folderOwner(thread, records)?.id === ownerId);
      const mark = db.prepare(
        `UPDATE read_files SET is_changed = 1, landed_by = ? WHERE thread_id = ? AND path = ?`,
      );
      store.transaction(() => {
        for (const { id } of readers) {
          for (const file of files) mark.run(landedBy ?? null, id, file);
        }
      });
    },
    async riderFor(threadId) {
      try {
        await saving.get(threadId);
        const thread = records.getThread(threadId);
        return thread === undefined ? undefined : await changedReads(thread);
      } catch (err) {
        log.warn({ err, threadId }, "looking for changed files a node read failed");
        return undefined;
      }
    },
    copy({ from, to }) {
      db.prepare(
        `INSERT OR IGNORE INTO read_files (thread_id, path, commit_sha, is_changed, landed_by)
           SELECT ?, path, commit_sha, is_changed, landed_by FROM read_files WHERE thread_id = ?`,
      ).run(to, from);
    },
  };
}
