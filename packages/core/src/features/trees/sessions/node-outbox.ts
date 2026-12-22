/**
 * Messages from canopy to a node: a child's brief, a report to its parent, a change its lead made.
 * A message is posted in the transaction of the change it tells about and stays in `node_outbox`
 * until the node's harness session took it, so a crash in between loses nothing. The harness drops
 * a second delivery of the same key.
 *
 * One tree sends one message at a time, which also starts its sessions one after another.
 */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import { z } from "zod";
import { RequestIdSchema } from "@/features/harness/port/ids";
import type { Store } from "@/features/store/store";
import type { ThreadRecords } from "../records/thread-records";
import type { OwnsCheck } from "../owns/owns-check";
import type { NodeSessions } from "./node-sessions";

const OutboxRowSchema = z.object({
  key: z.string().min(1),
  thread_id: z.string().min(1),
  text: z.string(),
});
type OutboxRow = z.infer<typeof OutboxRowSchema>;

export interface NodeOutbox {
  /** Adds a message. A key that is already waiting is left as it is. */
  post(message: { readonly key: string; readonly threadId: ThreadId; readonly text: string }): void;
  /** Whether a message to the node has not reached its session yet. */
  isPending(threadId: ThreadId): boolean;
  /**
   * Sends an open tree's messages, oldest first. A node that cannot be reached keeps its messages
   * for the next flush, and its parent is told. Never rejects.
   */
  flush(treeId: TreeId): Promise<void>;
  /** Runs `work` while no message of the tree is on its way. */
  between<T>(treeId: TreeId, work: () => Promise<T>): Promise<T>;
  /** Sends nothing more. Resolves when the message on its way has settled. */
  stop(): Promise<void>;
}

export function createNodeOutbox({
  store,
  records,
  sessions,
  riderFor = () => undefined,
  log,
  now = Date.now,
}: {
  store: Store;
  records: ThreadRecords;
  sessions: Pick<NodeSessions, "ensureSession">;
  /** What goes before the node's next message without a message of its own. */
  riderFor?: OwnsCheck["riderFor"];
  log: Logger;
  now?: () => number;
}): NodeOutbox {
  const { db } = store;
  const chains = new Map<TreeId, Promise<void>>();
  let stopped = false;

  const isDropped = (threadId: ThreadId): boolean =>
    (records.getThread(threadId)?.lifecycle ?? "dropped") === "dropped";

  const discard = (row: OutboxRow): void => {
    db.prepare("DELETE FROM node_outbox WHERE key = ?").run(row.key);
  };

  function post(message: { key: string; threadId: ThreadId; text: string }): void {
    db.prepare(
      "INSERT OR IGNORE INTO node_outbox (key, thread_id, text, created_at) VALUES (?, ?, ?, ?)",
    ).run(message.key, message.threadId, message.text, now());
  }

  const waiting = (treeId: TreeId): OutboxRow[] =>
    db
      .prepare(
        `SELECT node_outbox.key, thread_id, text FROM node_outbox
           JOIN threads ON threads.id = thread_id
           WHERE threads.tree_id = ? ORDER BY node_outbox.rowid`,
      )
      .all(treeId)
      .map((row) => OutboxRowSchema.parse(row));

  /** Why the message did not arrive, or undefined when it is dealt with. */
  async function send(row: OutboxRow): Promise<string | undefined> {
    const threadId = row.thread_id;
    if (isDropped(threadId)) {
      discard(row);
      return undefined;
    }
    const session = await sessions.ensureSession(threadId);
    if (!session.ok) return session.error.message;
    // `remove_node` can run while the session starts.
    if (isDropped(threadId)) {
      discard(row);
      return undefined;
    }
    const { sessionId, harness } = session.value;
    const rider = riderFor(threadId);
    const delivered = await harness.deliver({
      sessionId,
      requestId: RequestIdSchema.parse(`node-outbox:${row.key}`),
      parts: [{ type: "text", markdown: rider ? `${rider.text}\n\n${row.text}` : row.text }],
      whenBusy: "followUp",
    });
    if (!delivered.ok) return `The harness does not know session ${sessionId}.`;
    records.batch(() => {
      discard(row);
      const thread = records.getThread(threadId);
      if (thread === undefined || delivered.value.kind === "duplicate") return;
      rider?.delivered();
      records.updateThread({
        id: threadId,
        patch: { messageCount: thread.messageCount + 1, lastActivityAt: now() },
      });
    });
    // Removed while the message was on its way: that stop came too early to reach this turn.
    if (isDropped(threadId)) await harness.abort({ sessionId });
    return undefined;
  }

  function tellParent(row: OutboxRow, problem: string): void {
    const thread = records.getThread(row.thread_id);
    if (thread === undefined || thread.parentId === null) return;
    post({
      key: `unreachable:${row.key}`,
      threadId: thread.parentId,
      text:
        `[canopy] A message to "${thread.title}" could not be delivered: ${problem} ` +
        "Canopy tries again when a node in this tree is added, changed or done. Use " +
        "remove_node to give up on it.",
    });
  }

  async function drain(treeId: TreeId): Promise<void> {
    const unreachable = new Set<ThreadId>();
    while (!stopped) {
      const tree = records.getTree(treeId);
      if (tree === undefined || tree.closed !== null) return;
      const row = waiting(treeId).find((each) => !unreachable.has(each.thread_id));
      if (row === undefined) return;
      let problem: string | undefined;
      try {
        problem = await send(row);
      } catch (err) {
        problem = err instanceof Error ? err.message : String(err);
      }
      if (problem === undefined) continue;
      log.warn({ threadId: row.thread_id, key: row.key, problem }, "a node could not be reached");
      unreachable.add(row.thread_id);
      tellParent(row, problem);
    }
  }

  /** One at a time per tree, in the order they were asked for. */
  function between<T>(treeId: TreeId, work: () => Promise<T>): Promise<T> {
    const result = (chains.get(treeId) ?? Promise.resolve()).then(work);
    const settled = (): void => {
      if (chains.get(treeId) === next) chains.delete(treeId);
    };
    const next: Promise<void> = result.then(settled, settled);
    chains.set(treeId, next);
    return result;
  }

  return {
    post,
    isPending: (threadId) =>
      db.prepare("SELECT 1 FROM node_outbox WHERE thread_id = ? LIMIT 1").get(threadId) !==
      undefined,
    between,
    flush: (treeId) =>
      between(treeId, () => drain(treeId)).catch((err: unknown) =>
        log.error({ err, treeId }, "sending node messages failed"),
      ),
    async stop() {
      stopped = true;
      await Promise.all(chains.values());
    },
  };
}
