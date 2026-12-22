/**
 * The cards of Terminal tabs, in the `cards` table next to the nodes' cards: a row has a thread or
 * a tab, never both. A tab's card is one extension dialog; the row keeps the dialog, so its answer
 * needs nothing else after a server restart.
 */
import { randomUUID } from "node:crypto";
import { DialogRequest } from "@pi-canopy/host/protocol/messages";
import {
  type AnswerableCard,
  AnswerableCardSchema,
  type CardAnswer,
  CardAnswerSchema,
  type CardId,
  type CardPrompt,
} from "@pi-canopy/shared/cards/cards";
import type { ProjectId, Ts } from "@pi-canopy/shared/keys";
import type { TerminalTabId } from "@pi-canopy/shared/terminal/terminal-tab";
import { z } from "zod";
import type { Store } from "@/features/store/store";

export type TabCard = {
  readonly tabId: TerminalTabId;
  readonly card: AnswerableCard;
  readonly dialog: DialogRequest;
  readonly state:
    | { readonly kind: "open" }
    | { readonly kind: "withdrawn" }
    | { readonly kind: "answered"; readonly answer: CardAnswer };
};

export interface TabCards {
  /** Adds the dialog's card. Does nothing when it has one already. */
  open(card: {
    readonly tabId: TerminalTabId;
    readonly dialog: DialogRequest;
    readonly prompt: CardPrompt;
  }): void;
  /** Undefined for a node's card too. */
  get(id: CardId): TabCard | undefined;
  /** The open cards of the project's open tabs, oldest first. */
  listOpen(projectId: ProjectId): TabCard[];
  /** The tab's open cards, oldest first. */
  listOpenOf(tabId: TerminalTabId): TabCard[];
  /** False when the card is not open any more. */
  answer(id: CardId, answer: CardAnswer): boolean;
  /** Nobody waits for this dialog any more. Does nothing when its card is not open. */
  withdraw(dialogId: string): void;
  withdrawAll(tabId: TerminalTabId): void;
  /** The tab closed. */
  removeAll(tabId: TerminalTabId): void;
}

const json = <T extends z.ZodType>(schema: T) =>
  z
    .string()
    .transform((text): unknown => JSON.parse(text))
    .pipe(schema);

const Common = z.object({
  tab_id: z.string(),
  card: json(AnswerableCardSchema),
  purpose: json(DialogRequest),
});

const Row = z
  .discriminatedUnion("state", [
    Common.extend({ state: z.literal("open") }),
    Common.extend({ state: z.literal("withdrawn") }),
    Common.extend({ state: z.literal("answered"), answer: json(CardAnswerSchema) }),
  ])
  .transform((row): TabCard => ({
    tabId: row.tab_id,
    card: row.card,
    dialog: row.purpose,
    state:
      row.state === "answered" ? { kind: "answered", answer: row.answer } : { kind: row.state },
  }));

const sourceKey = (dialogId: string): string => `terminal-dialog:${dialogId}`;

export function createTabCards({
  store,
  now = Date.now,
}: {
  store: Store;
  now?: () => Ts;
}): TabCards {
  const { db } = store;
  return {
    open({ tabId, dialog, prompt }) {
      const id = randomUUID();
      const createdAt = now();
      const card: AnswerableCard = {
        kind: "prompt",
        origin: "harness",
        prompt,
        id,
        key: `card:${id}`,
        createdAt,
      };
      db.prepare(
        `INSERT INTO cards (id, tab_id, source_key, card, purpose, state, created_at)
         VALUES (?, ?, ?, ?, ?, 'open', ?) ON CONFLICT (source_key) DO NOTHING`,
      ).run(
        id,
        tabId,
        sourceKey(dialog.dialogId),
        JSON.stringify(card),
        JSON.stringify(dialog),
        createdAt,
      );
    },
    get(id) {
      const row = db.prepare("SELECT * FROM cards WHERE id = ? AND tab_id IS NOT NULL").get(id);
      return row === undefined ? undefined : Row.parse(row);
    },
    listOpen: (projectId) =>
      db
        .prepare(
          `SELECT cards.* FROM cards JOIN terminal_tabs ON terminal_tabs.id = cards.tab_id
           WHERE terminal_tabs.project_id = ? AND terminal_tabs.closed_at IS NULL
             AND cards.state = 'open'
           ORDER BY cards.created_at, cards.rowid`,
        )
        .all(projectId)
        .map((row) => Row.parse(row)),
    listOpenOf: (tabId) =>
      db
        .prepare(
          "SELECT * FROM cards WHERE tab_id = ? AND state = 'open' ORDER BY created_at, rowid",
        )
        .all(tabId)
        .map((row) => Row.parse(row)),
    answer(id, answer) {
      const { changes } = db
        .prepare(
          `UPDATE cards SET state = 'answered', answer = ?, delivery = 'now', answered_at = ?
           WHERE id = ? AND tab_id IS NOT NULL AND state = 'open'`,
        )
        .run(JSON.stringify(answer), now(), id);
      return changes !== 0;
    },
    withdraw(dialogId) {
      db.prepare(
        "UPDATE cards SET state = 'withdrawn' WHERE source_key = ? AND state = 'open'",
      ).run(sourceKey(dialogId));
    },
    withdrawAll(tabId) {
      db.prepare("UPDATE cards SET state = 'withdrawn' WHERE tab_id = ? AND state = 'open'").run(
        tabId,
      );
    },
    removeAll(tabId) {
      db.prepare("DELETE FROM cards WHERE tab_id = ?").run(tabId);
    },
  };
}
