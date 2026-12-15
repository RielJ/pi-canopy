/**
 * The `cards` table. A row is written before the session waits on it, so a card survives a server
 * restart; the waiting itself lives in `Cards`.
 */
import {
  type Card,
  type CardAnswer,
  CardAnswerSchema,
  type CardOwner,
  CardOwnerSchema,
  type CardPrompt,
  CardPromptSchema,
  cardSource,
  type CardState,
} from "@pi-canopy/shared/engine/cards";
import { z } from "zod";
import type { Store } from "@/features/store/open-store";

export interface CardRow {
  card: Card;
  sessionKey: string;
  dialogId: string | undefined;
  answerRequestId: string | undefined;
  /** Whether the answer reached a session that was still waiting. */
  deliveredLive: boolean;
}

const Row = z.object({
  id: z.int(),
  owner: z.string(),
  session_key: z.string(),
  dialog_id: z.string().nullable(),
  payload: z.string(),
  state: z.enum(["open", "answered", "withdrawn"]),
  answer: z.string().nullable(),
  answer_request_id: z.string().nullable(),
  delivered_live: z.int(),
  created_at: z.int(),
  hold_until: z.int().nullable(),
  closed_at: z.int().nullable(),
});

const json = (text: string): unknown => JSON.parse(text);

function toRow(raw: unknown): CardRow {
  const row = Row.parse(raw);
  const prompt = CardPromptSchema.parse(json(row.payload));
  let status: CardState;
  if (row.state === "open") status = { state: "open" };
  else if (row.state === "answered") {
    status = {
      state: "answered",
      answer: CardAnswerSchema.parse(json(row.answer ?? "null")),
      answeredAt: row.closed_at ?? row.created_at,
    };
  } else status = { state: "withdrawn", withdrawnAt: row.closed_at ?? row.created_at };
  return {
    card: {
      id: row.id,
      owner: CardOwnerSchema.parse(json(row.owner)),
      source: cardSource(prompt.kind),
      prompt,
      status,
      createdAt: row.created_at,
      ...(row.hold_until === null ? {} : { holdUntil: row.hold_until }),
    },
    sessionKey: row.session_key,
    dialogId: row.dialog_id ?? undefined,
    answerRequestId: row.answer_request_id ?? undefined,
    deliveredLive: row.delivered_live === 1,
  };
}

function ownerId(owner: CardOwner): string {
  return owner.type === "terminal" ? owner.tabId : owner.nodeId;
}

export class CardRows {
  constructor(private readonly store: Store) {}

  get(id: number): CardRow | undefined {
    const row = this.store.db.prepare("SELECT * FROM cards WHERE id = ?").get(id);
    return row === undefined ? undefined : toRow(row);
  }

  byDialog(dialogId: string): CardRow | undefined {
    const row = this.store.db.prepare("SELECT * FROM cards WHERE dialog_id = ?").get(dialogId);
    return row === undefined ? undefined : toRow(row);
  }

  /** The session's open cards, oldest first. */
  openFor(sessionKey: string): CardRow[] {
    return this.store.db
      .prepare("SELECT * FROM cards WHERE session_key = ? AND state = 'open' ORDER BY id")
      .all(sessionKey)
      .map(toRow);
  }

  /** The open cards of a project's Terminal tabs, oldest first. */
  openInProject(projectId: string): CardRow[] {
    return this.store.db
      .prepare(
        `SELECT * FROM cards WHERE state = 'open' AND owner_kind = 'terminal'
           AND json_extract(owner, '$.projectId') = ? ORDER BY id`,
      )
      .all(projectId)
      .map(toRow);
  }

  insert(input: {
    owner: CardOwner;
    sessionKey: string;
    dialogId: string | undefined;
    prompt: CardPrompt;
    createdAt: number;
    holdUntil: number | undefined;
  }): CardRow {
    return this.store.transaction((tx) => {
      const result = tx.db
        .prepare(
          `INSERT INTO cards (owner_kind, owner_id, owner, session_key, dialog_id, source, kind,
             payload, state, created_at, hold_until)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
        )
        .run(
          input.owner.type,
          ownerId(input.owner),
          JSON.stringify(input.owner),
          input.sessionKey,
          input.dialogId ?? null,
          cardSource(input.prompt.kind),
          input.prompt.kind,
          JSON.stringify(input.prompt),
          input.createdAt,
          input.holdUntil ?? null,
        );
      const id = Number(result.lastInsertRowid);
      tx.changed({ table: "cards", key: String(id), op: "insert" });
      const row = this.get(id);
      if (row === undefined) throw new Error(`card ${id} vanished after insert`);
      return row;
    });
  }

  /** Records the answer on an open card. False when it was no longer open. */
  answer(id: number, answer: CardAnswer, requestId: string, at: number): boolean {
    return this.store.transaction((tx) => {
      const result = tx.db
        .prepare(
          `UPDATE cards SET state = 'answered', answer = ?, answer_request_id = ?, closed_at = ?
             WHERE id = ? AND state = 'open'`,
        )
        .run(JSON.stringify(answer), requestId, at, id);
      if (result.changes === 0) return false;
      tx.changed({ table: "cards", key: String(id), op: "update" });
      return true;
    });
  }

  markDelivered(id: number): void {
    this.store.transaction((tx) => {
      tx.db.prepare("UPDATE cards SET delivered_live = 1 WHERE id = ?").run(id);
      tx.changed({ table: "cards", key: String(id), op: "update" });
    });
  }

  /** Withdraws the session's open cards; returns their ids. */
  withdrawOpen(sessionKey: string, at: number): number[] {
    return this.store.transaction((tx) => {
      const ids = this.openFor(sessionKey).map((row) => row.card.id);
      tx.db
        .prepare(
          "UPDATE cards SET state = 'withdrawn', closed_at = ? WHERE session_key = ? AND state = 'open'",
        )
        .run(at, sessionKey);
      for (const id of ids) tx.changed({ table: "cards", key: String(id), op: "update" });
      return ids;
    });
  }
}
