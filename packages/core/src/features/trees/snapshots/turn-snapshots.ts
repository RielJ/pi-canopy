/**
 * What each turn of an editing node changed: its worktree as a git tree before and after the turn
 * (pi-kit SN-1, SN-4 to SN-6). Only a node with a worktree of its own is recorded; any other works
 * in a folder that others change too.
 *
 * - Before: `hold` runs just before a message is delivered to a node that is not in a turn. A turn
 *   that starts without one (a queued follow-up) is recorded as it starts.
 * - After: when the turn ends. Landing waits for it (`settled`), because it changes the folder.
 *
 * The row is written when the turn starts and completed when it ends: a turn can outlive the server,
 * and the next one then records its end.
 *
 * `is_partial` marks a turn whose first tool call started before its "before" was taken, so that
 * snapshot can already hold some of the turn's work.
 */
import { randomUUID } from "node:crypto";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import { z } from "zod";
import type { HarnessEvent } from "@/features/harness/port/events";
import { type RequestId, type TurnId, TurnIdSchema } from "@/features/harness/port/ids";
import type { Store } from "@/features/store/store";
import type { ThreadRecords } from "../records/thread-records";
import { ownWorktree } from "../sessions/node-folders";
import { createShadowRepo, type TreeSnapshot } from "./shadow-repo";

/** A message waits at most this long for its snapshot (SN-4). */
const HOLD_MS = 3_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_MS = 30 * DAY_MS;

const LandingRowSchema = z
  .object({ from_head: z.string(), to_head: z.string() })
  .transform((row): Landing => ({ from: row.from_head, to: row.to_head }));

const TurnRowSchema = z.object({
  turn: z.number(),
  turn_id: TurnIdSchema,
  before_tree: z.string(),
  before_head: z.string(),
  is_partial: z.number().transform((value) => value === 1),
  started_at: z.number(),
  after_tree: z.string().nullable(),
  after_head: z.string().nullable(),
  ended_at: z.number().nullable(),
});

export type TurnSnapshots = {
  /** From 1, in the order the node's recorded turns ran. */
  readonly turn: number;
  readonly turnId: TurnId;
  readonly before: TreeSnapshot;
  /** Null while the turn runs, and when its end was not recorded. */
  readonly after: TreeSnapshot | null;
  readonly isPartial: boolean;
  readonly isRunning: boolean;
  readonly startedAt: number;
};

/** Canopy moved a node's branch from one commit to the other: the work of a node below it. */
export type Landing = { readonly from: string; readonly to: string };

export interface Snapshots {
  /** Work landed on the node's branch, maybe during its turn: that work is not the node's own. */
  landed(threadId: ThreadId, landing: Landing): void;
  /** Oldest first. None from before canopy recorded them. */
  landings(threadId: ThreadId): Landing[];
  /** Records the folder before the message is delivered. Resolves within `HOLD_MS`; never rejects. */
  hold(threadId: ThreadId, requestId: RequestId): Promise<void>;
  onEvent(threadId: ThreadId, event: HarnessEvent): void;
  /** Resolves when the snapshots the node has asked for so far are taken. Never rejects. */
  settled(threadId: ThreadId): Promise<void>;
  list(threadId: ThreadId): TurnSnapshots[];
  /** The node's folder as it is now, for a turn that still runs. Undefined when git fails. */
  current(threadId: ThreadId): Promise<TreeSnapshot | undefined>;
  /** The repository that holds the snapshots of the project at `repoPath`. */
  gitDirOf(repoPath: string): Promise<string>;
  /** Deletes what is past its time: 30 days after the tree was archived, closed or merged. */
  sweep(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

type Taken = TreeSnapshot & { readonly ref: string };
type Before = {
  readonly requestId: RequestId;
  readonly taken: Promise<Taken | undefined>;
  isDone: boolean;
};
type Running = { readonly before: Before; isPartial: boolean };

export function createSnapshots({
  store,
  records,
  dataDir,
  log,
  now = Date.now,
}: {
  store: Store;
  records: Pick<ThreadRecords, "getThread">;
  dataDir: string;
  log: Logger;
  now?: () => number;
}): Snapshots {
  const { db } = store;
  const shadow = createShadowRepo({ dataDir });
  /** One at a time per node, in order. */
  const chains = new Map<ThreadId, Promise<unknown>>();
  const held = new Map<ThreadId, Before>();
  const running = new Map<ThreadId, Running>();
  /** Refs without a row yet, so a sweep leaves them. */
  const fresh = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let sweeping: Promise<void> = Promise.resolve();

  function chain<T>(threadId: ThreadId, work: () => Promise<T>): Promise<T | undefined> {
    const next = (chains.get(threadId) ?? Promise.resolve()).then(work).catch((err: unknown) => {
      log.warn({ err, threadId }, "recording a node's folder failed");
      return undefined;
    });
    chains.set(threadId, next);
    void next.then(() => {
      if (chains.get(threadId) === next) chains.delete(threadId);
    });
    return next;
  }

  async function take(
    threadId: ThreadId,
    ref = `refs/canopy/${randomUUID()}`,
  ): Promise<Taken | undefined> {
    const thread = records.getThread(threadId);
    if (thread === undefined || ownWorktree(thread) === null) return undefined;
    if (thread.worktreePath === null) return undefined;
    fresh.add(ref);
    try {
      return { ...(await shadow.snapshot({ folder: thread.worktreePath, ref })), ref };
    } catch (error) {
      fresh.delete(ref);
      throw error;
    }
  }

  function takeBefore(threadId: ThreadId, requestId: RequestId): Before {
    const before: Before = {
      requestId,
      isDone: false,
      taken: chain(threadId, async () => {
        const taken = await take(threadId);
        before.isDone = true;
        return taken;
      }),
    };
    return before;
  }

  const dropHeld = (threadId: ThreadId): void => {
    const before = held.get(threadId);
    held.delete(threadId);
    void before?.taken.then((taken) => taken !== undefined && fresh.delete(taken.ref));
  };

  function started(threadId: ThreadId, turnId: TurnId, requestId: RequestId): void {
    const waiting = held.get(threadId);
    const isHeld = waiting?.requestId === requestId;
    if (isHeld) held.delete(threadId);
    else dropHeld(threadId);
    const before = isHeld ? waiting : takeBefore(threadId, requestId);
    const turn: Running = { before, isPartial: false };
    running.set(threadId, turn);
    const at = now();
    void chain(threadId, async () => {
      const taken = await before.taken;
      if (taken === undefined) return;
      // The node can be deleted while git runs; the sweep then removes the ref.
      if (records.getThread(threadId) !== undefined) {
        db.prepare(
          `INSERT INTO turn_snapshots (thread_id, turn, turn_id, before_ref, before_tree,
             before_head, is_partial, started_at)
           SELECT ?, coalesce(max(turn), 0) + 1, ?, ?, ?, ?, ?, ?
             FROM turn_snapshots WHERE thread_id = ?`,
        ).run(
          threadId,
          turnId,
          taken.ref,
          taken.tree,
          taken.head,
          turn.isPartial ? 1 : 0,
          at,
          threadId,
        );
      }
      fresh.delete(taken.ref);
    });
  }

  function ended(threadId: ThreadId, turnId: TurnId): void {
    running.delete(threadId);
    const at = now();
    void chain(threadId, async () => {
      const open = db
        .prepare(
          `SELECT 1 FROM turn_snapshots
             WHERE thread_id = ? AND turn_id = ? AND ended_at IS NULL`,
        )
        .get(threadId, turnId);
      if (open === undefined) return;
      const end = db.prepare(
        `UPDATE turn_snapshots SET after_ref = ?, after_tree = ?, after_head = ?, ended_at = ?
           WHERE thread_id = ? AND turn_id = ?`,
      );
      let after: Taken | undefined;
      try {
        after = await take(threadId);
      } finally {
        end.run(after?.ref ?? null, after?.tree ?? null, after?.head ?? null, at, threadId, turnId);
        if (after !== undefined) fresh.delete(after.ref);
      }
    });
  }

  /** The database knows a turn that a server before this one saw start. */
  const isInTurn = (threadId: ThreadId): boolean =>
    running.has(threadId) ||
    db
      .prepare("SELECT ended_at FROM turn_snapshots WHERE thread_id = ? ORDER BY turn DESC LIMIT 1")
      .get(threadId)?.["ended_at"] === null;

  /** Marks each tree that is archived, closed or merged, and forgets the mark of one that is not. */
  function deleteExpired(): void {
    const settled = `SELECT trees.id FROM trees JOIN threads ON threads.id = trees.id
      LEFT JOIN grafts ON grafts.tree_id = trees.id
      WHERE threads.archived = 1 OR trees.closed_at IS NOT NULL OR grafts.state = 'merged'`;
    const expired = now() - KEEP_MS;
    store.transaction(() => {
      db.exec(`DELETE FROM snapshot_settled WHERE tree_id NOT IN (${settled})`);
      db.prepare(
        `INSERT OR IGNORE INTO snapshot_settled (tree_id, settled_at) SELECT id, ? FROM (${settled})`,
      ).run(now());
      // A merged tree can still be worked in, so its newest turns count too.
      db.prepare(
        `DELETE FROM turn_snapshots WHERE coalesce(ended_at, started_at) < ? AND thread_id IN (
           SELECT threads.id FROM threads JOIN snapshot_settled USING (tree_id)
             WHERE settled_at < ?)`,
      ).run(expired, expired);
    });
  }

  const isKept = (ref: string): boolean =>
    fresh.has(ref) ||
    db
      .prepare("SELECT 1 FROM turn_snapshots WHERE before_ref = ? OR after_ref = ? LIMIT 1")
      .get(ref, ref) !== undefined;

  const sweep = (): Promise<void> => {
    sweeping = sweeping
      .then(async () => {
        deleteExpired();
        const deleted = await shadow.deleteRefs((ref) => !isKept(ref));
        if (deleted > 0) log.info({ deleted }, "old snapshots deleted");
      })
      .catch((err: unknown) => log.warn({ err }, "the snapshot sweep failed"));
    return sweeping;
  };

  return {
    async hold(threadId, requestId) {
      const thread = records.getThread(threadId);
      if (thread === undefined || ownWorktree(thread) === null || isInTurn(threadId)) return;
      dropHeld(threadId);
      const before = takeBefore(threadId, requestId);
      held.set(threadId, before);
      let limit: NodeJS.Timeout | undefined;
      const late = new Promise<void>((resolve) => {
        limit = setTimeout(resolve, HOLD_MS);
      });
      await Promise.race([before.taken, late]);
      clearTimeout(limit);
      if (!before.isDone) log.warn({ threadId }, "a message did not wait for its slow snapshot");
    },
    onEvent(threadId, event) {
      const turn = running.get(threadId);
      switch (event.type) {
        case "turnStarted": {
          const thread = records.getThread(threadId);
          if (thread === undefined || ownWorktree(thread) === null) return;
          started(threadId, event.turnId, event.requestId);
          return;
        }
        case "toolCallStarted":
          if (turn !== undefined && !turn.before.isDone) turn.isPartial = true;
          return;
        case "turnEnded":
          ended(threadId, event.turnId);
          return;
        default:
      }
    },
    landed(threadId, { from, to }) {
      db.prepare(
        `INSERT OR IGNORE INTO snapshot_landings (thread_id, from_head, to_head, landed_at)
           VALUES (?, ?, ?, ?)`,
      ).run(threadId, from, to, now());
    },
    landings: (threadId) =>
      db
        .prepare("SELECT from_head, to_head FROM snapshot_landings WHERE thread_id = ? ORDER BY id")
        .all(threadId)
        .map((row) => LandingRowSchema.parse(row)),
    async settled(threadId) {
      await chains.get(threadId);
    },
    async current(threadId) {
      // One ref per node, moved each time. The sweep deletes it.
      const ref = `refs/canopy/live/${threadId}`;
      const taken = await chain(threadId, () => take(threadId, ref));
      fresh.delete(ref);
      return taken;
    },
    gitDirOf: (repoPath) => shadow.gitDirOf(repoPath),
    list: (threadId) =>
      db
        .prepare(
          `SELECT turn, turn_id, before_tree, before_head, is_partial, started_at, after_tree,
             after_head, ended_at FROM turn_snapshots WHERE thread_id = ? ORDER BY turn`,
        )
        .all(threadId)
        .map((raw) => {
          const row = TurnRowSchema.parse(raw);
          return {
            turn: row.turn,
            turnId: row.turn_id,
            before: { tree: row.before_tree, head: row.before_head },
            after:
              row.after_tree === null || row.after_head === null
                ? null
                : { tree: row.after_tree, head: row.after_head },
            isPartial: row.is_partial,
            isRunning: row.ended_at === null,
            startedAt: row.started_at,
          };
        }),
    sweep,
    start() {
      void sweep();
      timer = setInterval(() => void sweep(), DAY_MS);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
      await Promise.all([sweeping, ...chains.values()]);
    },
  };
}
