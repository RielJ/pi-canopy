/**
 * The cards a node waits on: canopy's own questions, and the asks and approvals its harness raised.
 * A card stays on record after its answer, so answering it again returns the first answer and the
 * Needs-you view can show it.
 */
import { randomUUID } from "node:crypto";
import {
  type AnswerableCard,
  AnswerableCardSchema,
  type CardAnswer,
  CardAnswerSchema,
  type CardId,
} from "@pi-canopy/shared/cards/cards";
import {
  type ThreadId,
  ThreadIdSchema,
  type TreeId,
  type Ts,
  TsSchema,
} from "@pi-canopy/shared/keys";
import { AfterDropSchema } from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";
import { AskIdSchema, SessionIdSchema, TurnIdSchema } from "@/features/harness/port/ids";
import type { Store } from "@/features/store/store";
import type { ThreadRecords } from "../records/thread-records";

/** Who gets the answer, and what it does. */
export const CardPurposeSchema = z.discriminatedUnion("kind", [
  /** One question of an `ask_user` call. The cards of one call share its key. */
  z.object({ kind: z.literal("askUser"), callKey: z.string().min(1), question: z.string() }),
  /** The harness's own ask, which holds its turn. */
  z.object({
    kind: z.literal("harnessAsk"),
    sessionId: SessionIdSchema,
    turnId: TurnIdSchema,
    askId: AskIdSchema,
    question: z.string(),
  }),
  /** A tool call the harness holds until the user decides. */
  z.object({
    kind: z.literal("harnessApproval"),
    sessionId: SessionIdSchema,
    turnId: TurnIdSchema,
    callId: z.string().min(1),
  }),
  /** The lead wants to remove started work. */
  z.object({
    kind: z.literal("removeNode"),
    targetId: ThreadIdSchema,
    title: z.string(),
    after: AfterDropSchema.optional(),
  }),
  /** The head asks where it may change files. */
  z.object({ kind: z.literal("buildChoice") }),
]);
export type CardPurpose = z.infer<typeof CardPurposeSchema>;

const DeliverySchema = z.enum(["now", "queued"]);
export type CardDelivery = z.infer<typeof DeliverySchema>;

export type CardState =
  | { readonly kind: "open" }
  | { readonly kind: "withdrawn" }
  | {
      readonly kind: "answered";
      readonly answer: CardAnswer;
      readonly delivery: CardDelivery;
      readonly at: Ts;
      /** The thread whose page it was answered on. */
      readonly from: ThreadId;
    };

export type StoredCard = {
  /** The node that waits. */
  readonly threadId: ThreadId;
  readonly card: AnswerableCard;
  readonly purpose: CardPurpose;
  readonly createdAt: Ts;
  readonly state: CardState;
};

/** The part of a card its opener decides; the store gives it an id. */
export type CardContent =
  | Omit<Extract<AnswerableCard, { kind: "prompt" }>, "id" | "key" | "createdAt">
  | Omit<Extract<AnswerableCard, { kind: "build" }>, "id" | "key" | "createdAt">
  | Omit<Extract<AnswerableCard, { kind: "approval" }>, "id" | "key">;

/** The tool call an approval card asks about. */
export type HeldCall = Pick<
  Extract<CardPurpose, { kind: "harnessApproval" }>,
  "sessionId" | "turnId" | "callId"
>;

export type CardScope = { readonly threadId: ThreadId } | { readonly treeId: TreeId };

export interface CardStore {
  /** Adds an open card. For the same `sourceKey` again it does nothing and returns undefined. */
  open(card: {
    readonly threadId: ThreadId;
    readonly sourceKey: string;
    readonly content: CardContent;
    readonly purpose: CardPurpose;
  }): CardId | undefined;
  /** The approval card of a call, whatever its state. */
  ofCall(threadId: ThreadId, call: HeldCall): StoredCard | undefined;
  /** Lets an open approval card offer "Always allow" for these folders. */
  offerReadFolders(id: CardId, readFolders: readonly string[]): void;
  /** Undefined for a Terminal tab's card too. */
  get(id: CardId): StoredCard | undefined;
  /** Oldest first, withdrawn cards included. */
  list(scope: CardScope): StoredCard[];
  hasOpen(threadId: ThreadId): boolean;
  /** Closes an open card with its answer. */
  answer(args: {
    readonly id: CardId;
    readonly answer: CardAnswer;
    readonly delivery: CardDelivery;
    readonly from: ThreadId;
  }): void;
  /** The node was removed: nobody waits for its open cards. */
  withdraw(threadId: ThreadId): void;
  /** Nobody waits for this card any more, or its node took it back. Does nothing when not open. */
  withdrawCard(id: CardId): void;
}

const json = <T extends z.ZodType>(schema: T) =>
  z
    .string()
    .transform((text): unknown => JSON.parse(text))
    .pipe(schema);

const CommonRow = z.object({
  thread_id: ThreadIdSchema,
  card: json(AnswerableCardSchema),
  purpose: json(CardPurposeSchema),
  created_at: TsSchema,
});

const CardRowSchema = z
  .discriminatedUnion("state", [
    CommonRow.extend({ state: z.literal("open") }),
    CommonRow.extend({ state: z.literal("withdrawn") }),
    CommonRow.extend({
      state: z.literal("answered"),
      answer: json(CardAnswerSchema),
      delivery: DeliverySchema,
      answered_at: TsSchema,
      answered_from: ThreadIdSchema,
    }),
  ])
  .transform((row): StoredCard => ({
    threadId: row.thread_id,
    card: row.card,
    purpose: row.purpose,
    createdAt: row.created_at,
    state:
      row.state === "answered"
        ? {
            kind: "answered",
            answer: row.answer,
            delivery: row.delivery,
            at: row.answered_at,
            from: row.answered_from,
          }
        : { kind: row.state },
  }));

export function createCardStore({
  store,
  records,
  now = Date.now,
}: {
  store: Store;
  records: Pick<ThreadRecords, "touch">;
  now?: () => Ts;
}): CardStore {
  const { db } = store;
  const list: CardStore["list"] = (scope) => {
    const rows =
      "threadId" in scope
        ? db
            .prepare("SELECT * FROM cards WHERE thread_id = ? ORDER BY created_at, rowid")
            .all(scope.threadId)
        : db
            .prepare(
              `SELECT cards.* FROM cards JOIN threads ON threads.id = cards.thread_id
               WHERE threads.tree_id = ? ORDER BY cards.created_at, cards.rowid`,
            )
            .all(scope.treeId);
    return rows.map((row) => CardRowSchema.parse(row));
  };
  return {
    open({ threadId, sourceKey, content, purpose }) {
      const id = randomUUID();
      const createdAt = now();
      const card: AnswerableCard =
        content.kind === "approval"
          ? { ...content, id, key: `card:${id}` }
          : { ...content, id, key: `card:${id}`, createdAt };
      const { changes } = db
        .prepare(
          `INSERT INTO cards (id, thread_id, source_key, card, purpose, state, created_at)
           VALUES (?, ?, ?, ?, ?, 'open', ?) ON CONFLICT (source_key) DO NOTHING`,
        )
        .run(id, threadId, sourceKey, JSON.stringify(card), JSON.stringify(purpose), createdAt);
      if (changes === 0) return undefined;
      records.touch(threadId);
      return id;
    },
    ofCall: (threadId, { sessionId, turnId, callId }) =>
      list({ threadId }).find(
        ({ purpose }) =>
          purpose.kind === "harnessApproval" &&
          purpose.sessionId === sessionId &&
          purpose.turnId === turnId &&
          purpose.callId === callId,
      ),
    offerReadFolders(id, readFolders) {
      const row = db
        .prepare(
          `UPDATE cards SET card = json_set(card, '$.readFolders', json(?))
           WHERE id = ? AND state = 'open' AND card ->> '$.kind' = 'approval' RETURNING thread_id`,
        )
        .get(JSON.stringify(readFolders), id);
      if (row !== undefined) records.touch(ThreadIdSchema.parse(row["thread_id"]));
    },
    get(id) {
      const row = db.prepare("SELECT * FROM cards WHERE id = ? AND thread_id IS NOT NULL").get(id);
      return row === undefined ? undefined : CardRowSchema.parse(row);
    },
    list,
    hasOpen: (threadId) =>
      db
        .prepare("SELECT 1 FROM cards WHERE thread_id = ? AND state = 'open' LIMIT 1")
        .get(threadId) !== undefined,
    answer({ id, answer, delivery, from }) {
      const row = db
        .prepare(
          `UPDATE cards SET state = 'answered', answer = ?, delivery = ?, answered_at = ?,
             answered_from = ? WHERE id = ? AND state = 'open' RETURNING thread_id`,
        )
        .get(JSON.stringify(answer), delivery, now(), from, id);
      if (row === undefined) throw new Error(`card ${id} is not open`);
      records.touch(ThreadIdSchema.parse(row["thread_id"]));
    },
    withdraw(threadId) {
      const { changes } = db
        .prepare("UPDATE cards SET state = 'withdrawn' WHERE thread_id = ? AND state = 'open'")
        .run(threadId);
      if (changes !== 0) records.touch(threadId);
    },
    withdrawCard(id) {
      const row = db
        .prepare(
          `UPDATE cards SET state = 'withdrawn' WHERE id = ? AND state = 'open'
           RETURNING thread_id`,
        )
        .get(id);
      if (row !== undefined) records.touch(ThreadIdSchema.parse(row["thread_id"]));
    },
  };
}
