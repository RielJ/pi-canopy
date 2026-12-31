/**
 * Messages from canopy to a node: a child's brief, a report to its parent, a change its lead made.
 * A message is posted in the transaction of the change it tells about and stays in `node_outbox`
 * until the node's harness session took it, so a crash in between loses nothing. The harness drops
 * a second delivery of the same key.
 *
 * A message for a node whose turn runs stays here until that turn ends: a harness keeps what it
 * queues in memory, and drops it when the turn is stopped. When the user stops the node, what waits
 * goes before the node's next message instead of starting it again (`holdBack`).
 *
 * News that waits together goes in one turn, under the request id of the oldest (`JOINS`).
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
import { type RequestId, RequestIdSchema } from "@/features/harness/port/ids";
import { err, ok, type Result } from "@/features/harness/port/result";
import type { Store } from "@/features/store/store";
import type { NodeWaits } from "../cards/node-waits";
import { canopyNote, idAndTitle, openQuestionsText } from "../messages/node-texts";
import type { Snapshots } from "../snapshots/turn-snapshots";
import type { SentMessages } from "../messages/sent-messages";
import type { ThreadRecords } from "../records/thread-records";
import type { Rider } from "../owns/owns-check";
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

/**
 * How the keys of news start: texts that tell a node something and need nothing else from the turn
 * they start. Any other message has a turn of its own, because its request id says what the turn is:
 * the user's words, a brief, a question or its answer, a resume.
 */
const JOINS = [
  "report:",
  "complete:",
  "child-branch:",
  "child-checks:",
  "pull:",
  "drop:",
  "paused:",
  "redone:",
  "owed:",
  "handed-over:",
  "reopen-stuck:",
  "unreachable:",
] as const;
const canJoin = ({ key }: Pick<OutboxRow, "key">): boolean =>
  JOINS.some((prefix) => key.startsWith(prefix));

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
/** The id of a turn that goes on for whom it was: canopy's resume, or the user's Retry. */
export const resumeRequestId = (id: string): RequestId =>
  RequestIdSchema.parse(`${REQUEST_PREFIX}${RESUME_PREFIX}${id}`);
export const isResume = (requestId: string): boolean =>
  requestId.startsWith(REQUEST_PREFIX + RESUME_PREFIX);

/** Starts the key of a message that tells a node its brief changed (`edit-tools.ts`). */
export const UPDATE_PREFIX = "node-update:";
const HELD_UPDATE = `${RIDER_PREFIX}${UPDATE_PREFIX}`;
/** A changed brief of one node that was held back. */
const IS_HELD_UPDATE = `thread_id = ? AND substr(key, 1, ${HELD_UPDATE.length}) = '${HELD_UPDATE}'`;
export const isBriefUpdate = (requestId: string | undefined): boolean =>
  requestId?.startsWith(REQUEST_PREFIX + UPDATE_PREFIX) ?? false;

/** The key a stored message was posted under. Undefined for a message the user typed. */
export const outboxKeyOf = (requestId: string): string | undefined =>
  requestId.startsWith(REQUEST_PREFIX) ? requestId.slice(REQUEST_PREFIX.length) : undefined;

export type NodeMessage = Pick<Delivery, "requestId" | "parts" | "whenBusy">;

/**
 * `dropped`: the node was removed meanwhile, so the message was not sent. `handled`: the harness ran
 * it as a slash command, so the node got no work.
 */
export type Delivered = "delivered" | "handled" | "duplicate" | "dropped";

/** `busy`: the node runs a turn, so the message still waits. */
type Sent = Delivered | "busy";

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
   * The user stopped the node: what waits for it becomes a rider, so it starts no turn. A report it
   * wrote before it read a changed brief no longer stands.
   */
  holdBack(threadId: ThreadId): void;
  /**
   * For a node that reported while a changed brief was held back, as after a slash command, which
   * takes no rider: the brief becomes a message again and the report no longer stands. False when
   * there is no such brief.
   */
  releaseUpdate(threadId: ThreadId): boolean;
  /** Takes back a message that did not reach its node yet, held back or not. */
  withdraw(key: string): void;
  /**
   * Sends one message now, after the ones that already wait for the node; a running turn does not
   * take those, so they go after it. Call it inside `between`, so it cannot land in a session the
   * node is moving out of.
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
   * Sends an open tree's messages, oldest first. A node that runs a turn keeps its messages until
   * `turnEnded`. One that cannot be reached keeps them for the next flush, and its parent is told.
   * Never rejects.
   */
  flush(treeId: TreeId): Promise<void>;
  /** Sends what waited for the node's turn to end. Never rejects. */
  turnEnded(threadId: ThreadId): Promise<void>;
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
  waits,
  ridersOf = () => [],
  readsRiderFor = async () => undefined,
  beforeDelivery = async () => {},
  log,
  now = Date.now,
}: {
  store: Store;
  records: ThreadRecords;
  sessions: Pick<NodeSessions, "isInTurn" | "sessionForTurn" | "whileWaking">;
  sent: Pick<SentMessages, "record" | "forget" | "joinedTo" | "wentAlong">;
  waits: Pick<NodeWaits, "questionsToUser">;
  /** What goes before the node's next message without a message of its own. */
  ridersOf?: (threadId: ThreadId) => readonly (Rider | undefined)[];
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
  /** Nodes that kept a message because their turn ran. */
  const inTurn = new Set<ThreadId>();
  let stopped = false;

  const isDropped = (threadId: ThreadId): boolean =>
    (records.getThread(threadId)?.lifecycle ?? "dropped") === "dropped";

  /** The message on its way to the node must not run there any more. */
  const isUnwanted = (threadId: ThreadId): boolean =>
    isDropped(threadId) || cancelled.has(threadId);

  /** Also when it was held back meanwhile. */
  const withdraw = (key: string): void => {
    db.prepare("DELETE FROM node_outbox WHERE key IN (?, ?)").run(key, `${RIDER_PREFIX}${key}`);
  };
  const discard = (row: OutboxRow): void => withdraw(row.key);

  /** False once the message was taken back or held back. */
  const isWaiting = (row: OutboxRow): boolean =>
    db.prepare("SELECT 1 FROM node_outbox WHERE key = ?").get(row.key) !== undefined;

  /** Nothing for the head of canopy's own tree: it has no session, and a message would start one. */
  function post(message: { key: string; threadId: ThreadId; text: string }): void {
    db.prepare(
      `INSERT OR IGNORE INTO node_outbox (key, thread_id, text, created_at) SELECT ?, ?, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM trees WHERE id = ? AND system IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM node_outbox WHERE key = ?)`,
    ).run(
      message.key,
      message.threadId,
      message.text,
      now(),
      message.threadId,
      `${RIDER_PREFIX}${message.key}`,
    );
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

  /** The news right behind this message, up to the first one that needs a turn of its own. */
  function newsAfter(row: OutboxRow): OutboxRow[] {
    if (!canJoin(row)) return [];
    const later = db
      .prepare(
        `SELECT key, thread_id, text FROM node_outbox
           WHERE thread_id = ? AND NOT ${IS_RIDER}
             AND rowid > (SELECT rowid FROM node_outbox WHERE key = ?) ORDER BY rowid`,
      )
      .all(row.thread_id, row.key)
      .map((each) => OutboxRowSchema.parse(each));
    // One that was sent before goes by itself, so that it is recognised as sent.
    const wasSent = ({ key, thread_id: threadId }: OutboxRow): boolean =>
      sent.wentAlong(threadId, key, `${REQUEST_PREFIX}${row.key}`) ||
      sent.joinedTo({ threadId, requestId: `${REQUEST_PREFIX}${key}` }) !== undefined;
    const end = later.findIndex((each) => !canJoin(each) || wasSent(each));
    return end === -1 ? later : later.slice(0, end);
  }

  /** What was posted to go with the node's next message, and what others put before it. */
  function ridersFor(
    threadId: ThreadId,
    changed: Rider | undefined,
    isTyped: boolean,
  ): Rider | undefined {
    const rows = db
      .prepare(
        `SELECT key, thread_id, text FROM node_outbox
           WHERE thread_id = ? AND ${IS_RIDER} ORDER BY rowid`,
      )
      .all(threadId)
      .map((row) => OutboxRowSchema.parse(row));
    // Typing does not answer a question, so the node must say which ones are settled.
    const questions = isTyped ? waits.questionsToUser(threadId) : [];
    const open: Rider | undefined =
      questions.length === 0
        ? undefined
        : { text: openQuestionsText(questions), delivered: () => {} };
    const others = [...ridersOf(threadId), changed, open].filter((rider) => rider !== undefined);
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
  ): Promise<Result<Sent, SessionFailure>> =>
    sessions.whileWaking(args[0], () => handOverAwake(...args));

  /** `stored`: a message of canopy itself; it leaves the outbox when its delivery is recorded. */
  async function handOverAwake(
    threadId: ThreadId,
    message: NodeMessage,
    stored?: OutboxRow,
  ): Promise<Result<Sent, SessionFailure>> {
    const settled = (): void => {
      if (stored !== undefined) discard(stored);
    };
    // The harness knows the request ids it had, not the keys that went along under another's.
    const isRepeat =
      stored !== undefined && sent.wentAlong(threadId, stored.key, message.requestId);
    if (isUnwanted(threadId) || isRepeat) {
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
    if (stored !== undefined && !isWaiting(stored)) return ok("dropped");
    const { sessionId, harness } = session.value;
    const [first] = message.parts;
    // Anything before a slash command would make it plain text, so the notes wait for the next one.
    const isCommand = first?.type === "text" && isCommandText(first.markdown);
    const rider = isCommand ? undefined : ridersFor(threadId, changed, stored === undefined);
    const { requestId } = message;
    // Sent before, with an unknown outcome: the harness may have it, so nothing new joins it.
    const before = stored === undefined ? undefined : sent.joinedTo({ threadId, requestId });
    const news = stored === undefined ? [] : newsAfter(stored);
    const joined =
      before === undefined ? news : news.filter(({ key }) => before.some((old) => old.key === key));
    // One text: a harness may put something else between two.
    const together = [stored, ...joined].flatMap((row) => row?.text ?? []).join("\n\n");
    const parts = withRider(
      rider?.text,
      joined.length === 0 ? message.parts : [{ type: "text", markdown: together }],
    );
    sent.record({
      threadId,
      requestId,
      parts,
      lead: rider?.text,
      isCanopy: stored !== undefined,
      joined: joined.map(({ key, text }) => ({ key, text })),
    });
    let delivered: Awaited<ReturnType<typeof harness.deliver>>;
    try {
      delivered = await harness.deliver({
        ...message,
        sessionId,
        parts,
        onlyWhenFree: stored !== undefined,
      });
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
    if (kind === "busy") {
      sent.forget({ threadId, requestId });
      return ok("busy");
    }
    records.batch(() => {
      settled();
      for (const { key } of before ?? joined) withdraw(key);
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

  const sendStored = (row: OutboxRow): Promise<Result<Sent, SessionFailure>> =>
    handOver(
      row.thread_id,
      {
        requestId: RequestIdSchema.parse(`${REQUEST_PREFIX}${row.key}`),
        parts: [{ type: "text", markdown: row.text }],
        whenBusy: "followUp",
      },
      row,
    );

  /** Sends the message unless the node runs a turn. */
  async function send(row: OutboxRow): Promise<Result<Sent, SessionFailure>> {
    const { thread_id: threadId } = row;
    while (!stopped) {
      // Before the question: the turn can end while the harness answers.
      inTurn.add(threadId);
      if (await sessions.isInTurn(threadId)) return ok("busy");
      // Off before the delivery: one that fails also ends a turn, and must not be sent again at once.
      inTurn.delete(threadId);
      const result = await sendNow(row);
      // A turn that began meanwhile: ask again, so its end is not missed.
      if (!result.ok || result.value !== "busy") return result;
    }
    return ok("busy");
  }

  async function sendNow(row: OutboxRow): Promise<Result<Sent, SessionFailure>> {
    // `deliver` read its rows before it sent the first: this one can be taken back since.
    if (!isWaiting(row)) return ok("dropped");
    if (!row.key.startsWith(RESUME_PREFIX)) return sendStored(row);
    const { thread_id: threadId } = row;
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
        if (result.value === "busy") break;
      }
      const result = await handOver(threadId, message);
      if (!result.ok) return result;
      // Only a stored message is sent with `onlyWhenFree`.
      if (result.value === "busy") throw new Error("The harness refused a message as busy.");
      return ok(result.value);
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
        `A message to ${idAndTitle(thread)} could not be delivered: ${problem} ` +
          "Canopy tries again when a node in this tree is added, changed or done. Use " +
          "remove_node to give up on it.",
      ),
    });
  }

  async function drain(treeId: TreeId): Promise<void> {
    /** Nodes that run a turn or cannot be reached. */
    const skipped = new Set<ThreadId>();
    while (!stopped) {
      const tree = records.getTree(treeId);
      if (tree === undefined || tree.closed !== null) return;
      const row = waiting(treeId).find((each) => !skipped.has(each.thread_id));
      if (row === undefined) return;
      let problem: string | undefined;
      try {
        const result = await send(row);
        if (result.ok && result.value === "busy") skipped.add(row.thread_id);
        problem = result.ok ? undefined : result.error.message;
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
      if (problem === undefined) continue;
      log.warn({ threadId: row.thread_id, key: row.key, problem }, "a node could not be reached");
      skipped.add(row.thread_id);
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

  const flush = (treeId: TreeId): Promise<void> =>
    between(treeId, () => drain(treeId)).catch((error: unknown) =>
      log.error({ err: error, treeId }, "sending node messages failed"),
    );

  return {
    post,
    holdBack(threadId) {
      // What waits for a dropped node is discarded.
      if (isDropped(threadId)) return;
      records.batch(() => {
        db.prepare(
          `UPDATE node_outbox SET key = '${RIDER_PREFIX}' || key
             WHERE thread_id = ? AND NOT ${IS_RIDER}`,
        ).run(threadId);
        const isUnread = db
          .prepare(`SELECT 1 FROM node_outbox WHERE ${IS_HELD_UPDATE} LIMIT 1`)
          .get(threadId);
        const thread = records.getThread(threadId);
        if (isUnread === undefined || thread?.lifecycle !== "active") return;
        if (thread.reportedAt === null) return;
        records.updateThread({ id: threadId, patch: { reportedAt: null } });
      });
    },
    releaseUpdate(threadId) {
      const thread = records.getThread(threadId);
      if (thread?.lifecycle !== "active" || thread.reportedAt === null) return false;
      let isReleased = false;
      records.batch(() => {
        const { changes } = db
          .prepare(
            `UPDATE node_outbox SET key = substr(key, ${RIDER_PREFIX.length + 1}) WHERE ${IS_HELD_UPDATE}`,
          )
          .run(threadId);
        isReleased = Number(changes) > 0;
        if (isReleased) records.updateThread({ id: threadId, patch: { reportedAt: null } });
      });
      return isReleased;
    },
    withdraw,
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
    flush,
    async turnEnded(threadId) {
      const treeId = records.getThread(threadId)?.treeId;
      if (inTurn.delete(threadId) && treeId !== undefined) await flush(treeId);
    },
    async stop() {
      stopped = true;
      await Promise.all(chains.values());
    },
  };
}
