/**
 * A build child is given the paths it changes (`owns`). Nothing stops another node from changing
 * them; canopy compares what a node changed with what others own when its turn has ended, and tells
 * both sides once per path.
 *
 * The notices ride on the next message each side gets (`node-outbox.ts`). A message of their own
 * would start a turn, and a node that reported would not be done until that turn ended.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import { z } from "zod";
import type { Store } from "@/features/store/store";
import { isOpen } from "../children/child-state";
import { canopyNote, nodeName } from "../messages/node-texts";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { ownWorktree } from "../sessions/node-folders";
import type { NodeSessions } from "../sessions/node-sessions";
import type { Worktrees } from "../worktrees/worktrees";
import { changedFiles } from "./changed-files";

/** Git gets this long, so a slow repository does not hold up a node that is done. */
const CHECK_TIMEOUT_MS = 10_000;
/** Paths one notice lists; the rest are counted. */
const MAX_LISTED = 20;

export type OwnsHit = { readonly path: string; readonly ownerId: ThreadId };

/** Text to put before a node's next message; `delivered` marks it told. */
export type Rider = { readonly text: string; readonly delivered: () => void };

export interface OwnsCheck {
  /** Notes what an open node changed in paths others own, once it is quiet. Never rejects. */
  check(threadId: ThreadId): Promise<void>;
  /** What the node has not been told yet. */
  riderFor(threadId: ThreadId): Rider | undefined;
}

const inside = (path: string, owned: string): boolean =>
  path === owned || path.startsWith(`${owned}/`);

type OwnsNode = Pick<ThreadRecord, "id" | "parentId" | "lifecycle" | "archived" | "owns">;

/**
 * The live nodes whose `owns` a node's changes are checked against. Not the ones above it: their
 * area holds their children's work.
 */
export function ownersFor<T extends OwnsNode>(writer: OwnsNode, members: readonly T[]): T[] {
  const parentOf = new Map(members.map((member) => [member.id, member.parentId]));
  const above = new Set<ThreadId>();
  for (let id = writer.parentId; id !== null && !above.has(id); id = parentOf.get(id) ?? null) {
    above.add(id);
  }
  return members.filter(
    (member) =>
      member.owns.length > 0 &&
      member.id !== writer.id &&
      !above.has(member.id) &&
      !member.archived &&
      isOpen(member),
  );
}

/**
 * The changed paths other nodes own. A path in the writer's own `owns` is its own, unless it gave
 * the path to a child that is still open.
 */
export function ownsHits(
  writer: OwnsNode,
  owners: readonly OwnsNode[],
  files: readonly string[],
): OwnsHit[] {
  return files.flatMap((path) => {
    const isMine = writer.owns.some((owned) => inside(path, owned));
    return owners
      .filter((owner) => !isMine || owner.parentId === writer.id)
      .filter((owner) => owner.owns.some((owned) => inside(path, owned)))
      .map((owner) => ({ path, ownerId: owner.id }));
  });
}

const NoticeSchema = z.object({
  id: z.number(),
  writer_id: z.string(),
  owner_id: z.string(),
  path: z.string(),
});
type Notice = z.infer<typeof NoticeSchema>;

function listed(lines: readonly string[]): string {
  const rest = lines.length - MAX_LISTED;
  return [...lines.slice(0, MAX_LISTED), ...(rest > 0 ? [`- and ${rest} more`] : [])].join("\n");
}

export function createOwnsCheck({
  store,
  records,
  worktrees,
  sessions,
  log,
  now = Date.now,
}: {
  store: Store;
  records: Pick<ThreadRecords, "getThread" | "getTree" | "listThreads">;
  worktrees: Pick<Worktrees, "recordOf">;
  sessions: Pick<NodeSessions, "isQuiet">;
  log: Logger;
  now?: () => number;
}): OwnsCheck {
  const { db } = store;
  const nameOf = (id: ThreadId): string =>
    nodeName({ id, title: records.getThread(id)?.title ?? "a node" });

  async function run(threadId: ThreadId): Promise<void> {
    const writer = records.getThread(threadId);
    const kind = writer === undefined ? null : ownWorktree(writer);
    if (writer === undefined || kind === null || writer.worktreePath === null) return;
    if (!isOpen(writer) || records.getTree(writer.treeId)?.closed !== null) return;
    const members = () => records.listThreads({ treeId: writer.treeId, archived: true });
    if (ownersFor(writer, members()).length === 0) return;
    if (!(await sessions.isQuiet(threadId))) return;
    const worktree = worktrees.recordOf({ threadId, kind });
    if (worktree === undefined || worktree.branch === null) return;
    const changed = await changedFiles({
      worktree: worktree.path,
      branch: worktree.branch,
      baseSha: worktree.baseSha,
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (changed.kind === "failed") {
      log.warn({ threadId, problem: changed.message }, "checking a node's owns failed");
      return;
    }
    // The owners can change while git runs.
    const hits = ownsHits(writer, ownersFor(writer, members()), changed.files);
    if (hits.length === 0) return;
    const insert = db.prepare(
      `INSERT OR IGNORE INTO owns_notices (writer_id, owner_id, path, created_at)
       VALUES (?, ?, ?, ?)`,
    );
    store.transaction(() => {
      for (const { path, ownerId } of hits) insert.run(threadId, ownerId, path, now());
    });
  }

  const untold = (side: "owner" | "writer", threadId: ThreadId): Notice[] =>
    db
      .prepare(
        `SELECT id, writer_id, owner_id, path FROM owns_notices
         WHERE ${side}_id = ? AND ${side}_told = 0 ORDER BY id`,
      )
      .all(threadId)
      .map((row) => NoticeSchema.parse(row));

  return {
    async check(threadId) {
      try {
        await run(threadId);
      } catch (err) {
        log.warn({ err, threadId }, "checking a node's owns failed");
      }
    },
    riderFor(threadId) {
      const asOwner = untold("owner", threadId);
      const asWriter = untold("writer", threadId);
      const parts: string[] = [];
      if (asOwner.length > 0) {
        const lines = asOwner.map((each) => `- \`${each.path}\` by ${nameOf(each.writer_id)}`);
        parts.push(
          canopyNote(
            `Other nodes changed files you own:\n\n${listed(lines)}\n\n` +
              "Their work can conflict with yours when it lands.",
          ),
        );
      }
      if (asWriter.length > 0) {
        const lines = asWriter.map((each) => `- \`${each.path}\`: ${nameOf(each.owner_id)}`);
        parts.push(
          canopyNote(
            `You changed files other nodes own:\n\n${listed(lines)}\n\nNothing was ` +
              "blocked, and each owner is told. Leave these files to their owner where you can, or " +
              "expect a merge conflict.",
          ),
        );
      }
      if (parts.length === 0) return undefined;
      const mark = (side: "owner" | "writer", notices: readonly Notice[]): void => {
        const update = db.prepare(`UPDATE owns_notices SET ${side}_told = 1 WHERE id = ?`);
        for (const { id } of notices) update.run(id);
      };
      return {
        text: parts.join("\n\n"),
        delivered() {
          mark("owner", asOwner);
          mark("writer", asWriter);
        },
      };
    },
  };
}
