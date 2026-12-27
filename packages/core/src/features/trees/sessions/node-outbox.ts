/**
 * Messages from canopy to a node: a child's brief, a report to its parent, a change its lead made.
 * A message is posted in the transaction of the change it tells about and stays in `node_outbox`
 * until the node's harness session took it, so a crash in between loses nothing. The harness drops
 * a second delivery of the same key.
 *
 * One tree sends one message at a time, which also starts its sessions one after another. The user's
 * messages take their turn in the same line (`deliver`), but are not stored: the sender is told when
 * one does not arrive.
 */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import type { Logger } from "pino";
import { z } from "zod";
import { isCommandText } from "@/features/harness/port/command-text";
import type { Delivery } from "@/features/harness/port/harness";
import { RequestIdSchema } from "@/features/harness/port/ids";
import { err, ok, type Result } from "@/features/harness/port/result";
import type { Store } from "@/features/store/store";
import { canopyNote } from "../messages/node-texts";
import type { Snapshots } from "../snapshots/turn-snapshots";
import type { SentMessages } from "../messages/sent-messages";
import type { ThreadRecords } from "../records/thread-records";
import type { OwnsCheck, Rider } from "../owns/owns-check";
import type { ReadFiles } from "../reads/read-files";
import type { NodeSessions, SessionFailure } from "./node-sessions";

const OutboxRowSchema = z.object({
  key: z.string().min(1),
  thread_id: z.string().min(1),
  text: z.string(),
});
type OutboxRow = z.infer<typeof OutboxRowSchema>;

/** Keys of texts that wait for another message to go with. No other key starts with this. */
const RIDER_PREFIX = "rider:";
const IS_RIDER = `substr(node_outbox.key, 1, ${RIDER_PREFIX.length}) = '${RIDER_PREFIX}'`;

/** Before the key in the request id of a stored message. */
const REQUEST_PREFIX = "node-outbox:";
/** Stored messages with the user's own words: an answer to a card of the node, or a review. */
const USER_WORDS = ["ask-user:", "card-answer:", "review:"].map((key) => REQUEST_PREFIX + key);

/** Whether the user wrote the message a harness got under this id. */
export const isFromUser = (requestId: string): boolean =>
  !requestId.startsWith(REQUEST_PREFIX) ||
  USER_WORDS.some((prefix) => requestId.startsWith(prefix));

/** Starts the key of a message that lets a cut turn go on (`cut-turns.ts`). */
export const RESUME_PREFIX = "resume:";
export const isResume = (requestId: string): boolean =>
  requestId.startsWith(REQUEST_PREFIX + RESUME_PREFIX);

/** The key a stored message was posted under. Undefined for a message the user typed. */
export const outboxKeyOf = (requestId: string): string | undefined =>
  requestId.startsWith(REQUEST_PREFIX) ? requestId.slice(REQUEST_PREFIX.length) : undefined;

export type NodeMessage = Pick<Delivery, "requestId" | "parts" | "whenBusy">;

/**
 * `dropped`: the node was removed meanwhile, so the message was not sent. `handled`: the harness ran
 * it as a slash command, so the node got no work.
 */
export type Delivered = "delivered" | "handled" | "duplicate" | "dropped";

export interface NodeOutbox {
  /** Adds a message. A key that is already waiting is left as it is. */
  post(message: { readonly key: string; readonly threadId: ThreadId; readonly text: string }): void;
  /**
   * Adds a text that starts no turn: it goes before the node's next message, whoever sends that.
   * It does not count as pending.
   */
  postRider(rider: {
    readonly key: string;
    readonly threadId: ThreadId;
    readonly text: string;
  }): void;
  /**
   * Sends one message now, after the ones that already wait for the node. Call it inside `between`,
   * so it cannot land in a session the node is moving out of.
   */
  deliver(threadId: ThreadId, message: NodeMessage): Promise<Result<Delivered, SessionFailure>>;
  /**
   * Takes back the message that lets the node's cut turn go on. False when none waits. One that is on
   * its way is not sent, or the turn it starts is aborted at once.
   */
  cancelResume(threadId: ThreadId): boolean;
  /** Whether a resume that was taken back is still on its way: what its turn does is no news. */
  isCancelling(threadId: ThreadId): boolean;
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
  sent,
  riderFor = () => undefined,
  readsRiderFor = async () => undefined,
  beforeDelivery = async () => {},
  log,
  now = Date.now,
}: {
  store: Store;
  records: ThreadRecords;
  sessions: Pick<NodeSessions, "sessionForTurn" | "whileWaking">;
  sent: Pick<SentMessages, "record" | "forget">;
  /** What goes before the node's next message without a message of its own. */
  riderFor?: OwnsCheck["riderFor"];
  /** The same for the files that changed since the node read them. */
  readsRiderFor?: ReadFiles["riderFor"];
  /** Runs last before a message goes out, once the node's folder exists. */
  beforeDelivery?: Snapshots["hold"];
  log: Logger;
  now?: () => number;
}): NodeOutbox {
  const { db } = store;
  const chains = new Map<TreeId, Promise<void>>();
  /** Nodes a `deliver` is on its way to. `between` allows one per tree at a time. */
  const delivering = new Set<ThreadId>();
  /** Nodes a resume is on its way to, and those whose resume was taken back meanwhile. */
  const resuming = new Set<ThreadId>();
  const cancelled = new Set<ThreadId>();
  let stopped = false;

  const isDropped = (threadId: ThreadId): boolean =>
    (records.getThread(threadId)?.lifecycle ?? "dropped") === "dropped";

  /** The message on its way to the node must not run there any more. */
  const isUnwanted = (threadId: ThreadId): boolean =>
    isDropped(threadId) || cancelled.has(threadId);

  const discard = (row: OutboxRow): void => {
    db.prepare("DELETE FROM node_outbox WHERE key = ?").run(row.key);
  };

  /** Nothing for the head of canopy's own tree: it has no session, and a message would start one. */
  function post(message: { key: string; threadId: ThreadId; text: string }): void {
    db.prepare(
      `INSERT OR IGNORE INTO node_outbox (key, thread_id, text, created_at) SELECT ?, ?, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM trees WHERE id = ? AND system IS NOT NULL)`,
    ).run(message.key, message.threadId, message.text, now(), message.threadId);
  }

  /** Not those to an archived node: a message would start it. They wait until it is unarchived. */
  const waiting = (treeId: TreeId): OutboxRow[] =>
    db
      .prepare(
        `SELECT node_outbox.key, thread_id, text FROM node_outbox
           JOIN threads ON threads.id = thread_id
           WHERE threads.tree_id = ? AND threads.archived = 0 AND NOT ${IS_RIDER}
           ORDER BY node_outbox.rowid`,
      )
      .all(treeId)
      .map((row) => OutboxRowSchema.parse(row));

  /** What was posted to go with the node's next message, and what others put before it. */
  function ridersFor(threadId: ThreadId, changed: Rider | undefined): Rider | undefined {
    const rows = db
      .prepare(
        `SELECT key, thread_id, text FROM node_outbox
           WHERE thread_id = ? AND ${IS_RIDER} ORDER BY rowid`,
      )
      .all(threadId)
      .map((row) => OutboxRowSchema.parse(row));
    const others = [riderFor(threadId), changed].filter((rider) => rider !== undefined);
    if (rows.length + others.length === 0) return undefined;
    return {
      text: [...rows, ...others].map(({ text }) => text).join("\n\n"),
      delivered() {
        rows.forEach(discard);
        for (const rider of others) rider.delivered();
      },
    };
  }

  /** The message with what goes before it. */
  function withRider(text: string | undefined, parts: readonly UserPart[]): readonly UserPart[] {
    if (text === undefined) return parts;
    const [first, ...rest] = parts;
    return first?.type === "text"
      ? [{ type: "text", markdown: `${text}\n\n${first.markdown}` }, ...rest]
      : [{ type: "text", markdown: text }, ...parts];
  }

  /** A session that sleeps shows as waking until it has the message. */
  const handOver = (
    ...args: Parameters<typeof handOverAwake>
  ): Promise<Result<Delivered, SessionFailure>> =>
    sessions.whileWaking(args[0], () => handOverAwake(...args));

  /** `stored`: a message of canopy itself; it leaves the outbox when its delivery is recorded. */
  async function handOverAwake(
    threadId: ThreadId,
    message: NodeMessage,
    stored?: OutboxRow,
  ): Promise<Result<Delivered, SessionFailure>> {
    const settled = (): void => {
      if (stored !== undefined) discard(stored);
    };
    if (isUnwanted(threadId)) {
      settled();
      return ok("dropped");
    }
    const session = await sessions.sessionForTurn(threadId);
    if (!session.ok) return session;
    const changed = await readsRiderFor(threadId);
    await beforeDelivery(threadId, message.requestId);
    // `remove_node`, or the user's Stop of a resume, can run while the session starts.
    if (isUnwanted(threadId)) {
      settled();
      return ok("dropped");
    }
    const { sessionId, harness } = session.value;
    const [first] = message.parts;
    // Anything before a slash command would make it plain text, so the notes wait for the next one.
    const isCommand = first?.type === "text" && isCommandText(first.markdown);
    const rider = isCommand ? undefined : ridersFor(threadId, changed);
    const parts = withRider(rider?.text, message.parts);
    const { requestId } = message;
    sent.record({
      threadId,
      requestId,
      parts,
      lead: rider?.text,
      isCanopy: stored !== undefined,
    });
    let delivered: Awaited<ReturnType<typeof harness.deliver>>;
    try {
      delivered = await harness.deliver({ ...message, sessionId, parts });
    } catch (error) {
      // Its process did not start or stopped. What was sent stays recorded: the harness can have
      // the message already, and a retry has the same id.
      return err({
        kind: "harness_unavailable",
        message: error instanceof Error ? error.message : String(error),
      });
    }
    if (!delivered.ok) {
      sent.forget({ threadId, requestId });
      return err({
        kind: "session_gone",
        message: `The harness does not know session ${sessionId}.`,
      });
    }
    const { kind } = delivered.value;
    records.batch(() => {
      settled();
      const thread = records.getThread(threadId);
      if (thread === undefined || kind === "duplicate") return;
      if (kind === "handled") {
        records.updateThread({ id: threadId, patch: { lastActivityAt: now() } });
        return;
      }
      rider?.delivered();
      records.updateThread({
        id: threadId,
        patch: { messageCount: thread.messageCount + 1, lastActivityAt: now() },
      });
    });
    // Stopped while the message was on its way: that stop came too early to reach this turn.
    if (isUnwanted(threadId)) await harness.abort({ sessionId });
    return ok(kind === "duplicate" || kind === "handled" ? kind : "delivered");
  }

  const sendStored = (row: OutboxRow): Promise<Result<Delivered, SessionFailure>> =>
    handOver(
      row.thread_id,
      {
        requestId: RequestIdSchema.parse(`${REQUEST_PREFIX}${row.key}`),
        parts: [{ type: "text", markdown: row.text }],
        whenBusy: "followUp",
      },
      row,
    );

  async function send(row: OutboxRow): Promise<Result<Delivered, SessionFailure>> {
    if (!row.key.startsWith(RESUME_PREFIX)) return sendStored(row);
    const { key, thread_id: threadId } = row;
    // `deliver` read its rows before it sent the first: this one can be taken back since.
    if (db.prepare("SELECT 1 FROM node_outbox WHERE key = ?").get(key) === undefined) {
      return ok("dropped");
    }
    resuming.add(threadId);
    try {
      const result = await sendStored(row);
      // Nobody waits for it, so nobody is told that it did not arrive.
      return !result.ok && cancelled.has(threadId) ? ok("dropped") : result;
    } catch (error) {
      if (!cancelled.has(threadId)) throw error;
      log.warn({ err: error, threadId }, "stopping a resumed turn failed");
      return ok("dropped");
    } finally {
      resuming.delete(threadId);
      cancelled.delete(threadId);
    }
  }

  async function deliver(
    threadId: ThreadId,
    message: NodeMessage,
  ): Promise<Result<Delivered, SessionFailure>> {
    const treeId = records.getThread(threadId)?.treeId;
    if (treeId === undefined) return ok("dropped");
    if (stopped) return err({ kind: "harness_unavailable", message: "The server is stopping." });
    delivering.add(threadId);
    try {
      for (const row of waiting(treeId).filter((each) => each.thread_id === threadId)) {
        const result = await send(row);
        if (!result.ok) return result;
      }
      return await handOver(threadId, message);
    } finally {
      delivering.delete(threadId);
    }
  }

  function tellParent(row: OutboxRow, problem: string): void {
    const thread = records.getThread(row.thread_id);
    if (thread === undefined || thread.parentId === null) return;
    post({
      key: `unreachable:${row.key}`,
      threadId: thread.parentId,
      text: canopyNote(
        `A message to "${thread.title}" could not be delivered: ${problem} ` +
          "Canopy tries again when a node in this tree is added, changed or done. Use " +
          "remove_node to give up on it.",
      ),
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
        const result = await send(row);
        problem = result.ok ? undefined : result.error.message;
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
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
    postRider: (rider) => post({ ...rider, key: `${RIDER_PREFIX}${rider.key}` }),
    deliver,
    cancelResume(threadId) {
      const { changes } = db
        .prepare("DELETE FROM node_outbox WHERE thread_id = ? AND substr(key, 1, ?) = ?")
        .run(threadId, RESUME_PREFIX.length, RESUME_PREFIX);
      if (Number(changes) === 0) return false;
      if (resuming.has(threadId)) cancelled.add(threadId);
      return true;
    },
    isCancelling: (threadId) => cancelled.has(threadId),
    isPending: (threadId) =>
      delivering.has(threadId) ||
      db
        .prepare(`SELECT 1 FROM node_outbox WHERE thread_id = ? AND NOT ${IS_RIDER} LIMIT 1`)
        .get(threadId) !== undefined,
    between,
    flush: (treeId) =>
      between(treeId, () => drain(treeId)).catch((error: unknown) =>
        log.error({ err: error, treeId }, "sending node messages failed"),
      ),
    async stop() {
      stopped = true;
      await Promise.all(chains.values());
    },
  };
}
