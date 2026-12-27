/**
 * The questions nodes asked with `ask`: who asks, who answers now, and the answer. An ask goes to a
 * node or to the user, and moves up to the user when no node answers it (`asks.ts`).
 */
import { randomUUID } from "node:crypto";
import { type AskKind, AskKindSchema } from "@pi-canopy/shared/cards/cards";
import { type ThreadId, ThreadIdSchema, type Ts, TsSchema } from "@pi-canopy/shared/keys";
import { z } from "zod";
import type { Store } from "@/features/store/store";
import type { CardScope } from "../cards/card-store";
import type { ThreadRecords } from "../records/thread-records";

export type AskState =
  | { readonly kind: "open" }
  | { readonly kind: "withdrawn" }
  | {
      readonly kind: "answered";
      readonly answer: string;
      /** The node that answered; null for the user. */
      readonly by: ThreadId | null;
      /** The thread whose page or session it was answered in. */
      readonly from: ThreadId;
      readonly at: Ts;
    };

/** Who answers: a node, or null for the user. */
export type AskRoute = {
  readonly to: ThreadId | null;
  /** The node it was meant for when another one answers now. */
  readonly handedFrom: ThreadId | null;
};

export type StoredAsk = AskRoute & {
  readonly id: string;
  /** The node that waits. */
  readonly threadId: ThreadId;
  readonly kind: AskKind;
  readonly question: string;
  /** The last node it was sent to; still set after it moved to the user. */
  readonly lastNode: ThreadId | null;
  /** The node in `to` was reminded. */
  readonly isReminded: boolean;
  readonly createdAt: Ts;
  readonly state: AskState;
};

export interface AskStore {
  open(ask: AskRoute & Pick<StoredAsk, "threadId" | "kind" | "question">): StoredAsk;
  get(id: string): StoredAsk | undefined;
  /** Oldest first, withdrawn asks included. */
  list(scope: CardScope): StoredAsk[];
  hasOpen(threadId: ThreadId): boolean;
  /** The open asks the node must answer. */
  openTo(threadId: ThreadId): StoredAsk[];
  /** Another node, or the user, answers from now on. */
  move(id: string, route: AskRoute): void;
  setReminded(id: string): void;
  answer(args: {
    readonly id: string;
    readonly answer: string;
    readonly by: ThreadId | null;
    readonly from: ThreadId;
  }): void;
  /** The node was removed: nobody waits for its answers. */
  withdraw(threadId: ThreadId): void;
  /** The node took this ask back. Does nothing when it is not open. */
  withdrawAsk(id: string): void;
}

const CommonRow = z.object({
  id: z.string().min(1),
  thread_id: ThreadIdSchema,
  kind: AskKindSchema,
  question: z.string(),
  to_id: ThreadIdSchema.nullable(),
  handed_from: ThreadIdSchema.nullable(),
  last_node_id: ThreadIdSchema.nullable(),
  reminded: z.number(),
  created_at: TsSchema,
});

const AskRowSchema = z
  .discriminatedUnion("state", [
    CommonRow.extend({ state: z.literal("open") }),
    CommonRow.extend({ state: z.literal("withdrawn") }),
    CommonRow.extend({
      state: z.literal("answered"),
      answer: z.string(),
      answered_by: ThreadIdSchema.nullable(),
      answered_from: ThreadIdSchema,
      answered_at: TsSchema,
    }),
  ])
  .transform((row): StoredAsk => ({
    id: row.id,
    threadId: row.thread_id,
    kind: row.kind,
    question: row.question,
    to: row.to_id,
    handedFrom: row.handed_from,
    lastNode: row.last_node_id,
    isReminded: row.reminded !== 0,
    createdAt: row.created_at,
    state:
      row.state === "answered"
        ? {
            kind: "answered",
            answer: row.answer,
            by: row.answered_by,
            from: row.answered_from,
            at: row.answered_at,
          }
        : { kind: row.state },
  }));

export function createAskStore({
  store,
  records,
  now = Date.now,
}: {
  store: Store;
  records: Pick<ThreadRecords, "touch">;
  now?: () => Ts;
}): AskStore {
  const { db } = store;
  const read = (rows: readonly unknown[]): StoredAsk[] =>
    rows.map((row) => AskRowSchema.parse(row));
  const get = (id: string): StoredAsk | undefined =>
    read(db.prepare("SELECT * FROM asks WHERE id = ?").all(id))[0];
  const mustGet = (id: string): StoredAsk => {
    const ask = get(id);
    if (ask === undefined) throw new Error(`ask ${id} is not stored`);
    return ask;
  };
  return {
    open({ threadId, kind, question, to, handedFrom }) {
      const id = `ask-${randomUUID()}`;
      db.prepare(
        `INSERT INTO asks (id, thread_id, kind, question, to_id, handed_from, last_node_id, state,
           created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      ).run(id, threadId, kind, question, to, handedFrom, to, now());
      records.touch(threadId);
      return mustGet(id);
    },
    get,
    list: (scope) =>
      read(
        "threadId" in scope
          ? db
              .prepare("SELECT * FROM asks WHERE thread_id = ? ORDER BY created_at, rowid")
              .all(scope.threadId)
          : db
              .prepare(
                `SELECT asks.* FROM asks JOIN threads ON threads.id = asks.thread_id
                 WHERE threads.tree_id = ? ORDER BY asks.created_at, asks.rowid`,
              )
              .all(scope.treeId),
      ),
    hasOpen: (threadId) =>
      db
        .prepare("SELECT 1 FROM asks WHERE thread_id = ? AND state = 'open' LIMIT 1")
        .get(threadId) !== undefined,
    openTo: (threadId) =>
      read(
        db
          .prepare(
            "SELECT * FROM asks WHERE to_id = ? AND state = 'open' ORDER BY created_at, rowid",
          )
          .all(threadId),
      ),
    move(id, { to, handedFrom }) {
      db.prepare(
        `UPDATE asks SET to_id = ?, handed_from = ?, last_node_id = COALESCE(?, last_node_id),
           reminded = 0 WHERE id = ?`,
      ).run(to, handedFrom, to, id);
      records.touch(mustGet(id).threadId);
    },
    setReminded(id) {
      db.prepare("UPDATE asks SET reminded = 1 WHERE id = ?").run(id);
    },
    answer({ id, answer, by, from }) {
      const { changes } = db
        .prepare(
          `UPDATE asks SET state = 'answered', answer = ?, answered_by = ?, answered_from = ?,
             answered_at = ? WHERE id = ? AND state = 'open'`,
        )
        .run(answer, by, from, now(), id);
      if (changes === 0) throw new Error(`ask ${id} is not open`);
      records.touch(mustGet(id).threadId);
    },
    withdraw(threadId) {
      const { changes } = db
        .prepare("UPDATE asks SET state = 'withdrawn' WHERE thread_id = ? AND state = 'open'")
        .run(threadId);
      if (changes !== 0) records.touch(threadId);
    },
    withdrawAsk(id) {
      const { changes } = db
        .prepare("UPDATE asks SET state = 'withdrawn' WHERE id = ? AND state = 'open'")
        .run(id);
      if (changes !== 0) records.touch(mustGet(id).threadId);
    },
  };
}
