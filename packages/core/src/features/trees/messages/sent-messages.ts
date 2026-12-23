/**
 * Which transcript entries are messages canopy sent, or carry a note of canopy before the user's
 * words. The harness saves both as plain user messages, and the user can type any prefix canopy
 * uses, so the text alone proves nothing.
 *
 * A message is recorded before it is delivered. The harness's `userMessage` event names its request
 * and the entry it became; `claim` ties the two when the text is the one that was sent. An entry
 * nobody claimed is shown as the user's own.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import { z } from "zod";
import type { Store } from "@/features/store/store";
import type { UserEntry, UserEntryView } from "@/features/transcript/user-rows";
import { readChangedFiles } from "./changed-files-text";
import { noteForUser, readNodeText } from "./node-texts";

const SentRowSchema = z.object({
  text: z.string(),
  lead: z.string().nullable(),
  is_canopy: z.number().transform((value) => value === 1),
});

const ClaimedRowSchema = z.object({ entry_key: z.string(), request_id: z.string() });

type MessageRef = { readonly threadId: ThreadId; readonly requestId: string };

export interface SentMessages {
  /** Call before the delivery: its event can come while the harness still takes the message. */
  record(
    message: MessageRef & {
      /** As delivered, with the lead. */
      readonly parts: readonly UserPart[];
      /** What canopy put before the message. */
      readonly lead: string | undefined;
      /** Canopy wrote the message itself, not only the lead. */
      readonly isCanopy: boolean;
    },
  ): void;
  /** The message did not arrive. */
  forget(message: MessageRef): void;
  /** Ties the message to its entry. Does nothing for a message that is not on record. */
  claim(message: MessageRef & { readonly entry: UserEntry }): void;
  viewOf(threadId: ThreadId, entry: UserEntry): UserEntryView | undefined;
  /** The request ids of the messages canopy wrote itself, by the key of the entry each became. */
  canopyRequests(threadId: ThreadId): ReadonlyMap<string, string>;
  /** A forked session keeps its entries' keys, so the fork's thread needs their records. */
  copy(args: { readonly from: ThreadId; readonly to: ThreadId }): void;
}

/** A harness may join text parts or trim them. */
const textOf = (parts: readonly UserPart[]): string =>
  parts
    .flatMap((part) => (part.type === "text" ? [part.markdown] : []))
    .join("\n\n")
    .trim();

function leadOf(lead: string): UserEntryView["lead"] {
  const { files, rest } = readChangedFiles(lead);
  return {
    sent: lead,
    ...(rest === "" ? {} : { shown: noteForUser(rest) }),
    ...(files.length === 0 ? {} : { changedFiles: files }),
  };
}

export function createSentMessages({ store }: { store: Store }): SentMessages {
  const { db } = store;
  return {
    record({ threadId, requestId, parts, lead, isCanopy }) {
      if (!isCanopy && lead === undefined) return;
      db.prepare(
        `INSERT INTO node_messages (thread_id, request_id, text, lead, is_canopy)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (thread_id, request_id) DO UPDATE
           SET text = excluded.text, lead = excluded.lead WHERE entry_key IS NULL`,
      ).run(threadId, requestId, textOf(parts), lead ?? null, isCanopy ? 1 : 0);
    },
    forget({ threadId, requestId }) {
      db.prepare(
        "DELETE FROM node_messages WHERE thread_id = ? AND request_id = ? AND entry_key IS NULL",
      ).run(threadId, requestId);
    },
    claim({ threadId, requestId, entry }) {
      db.prepare(
        `UPDATE node_messages SET entry_key = ?
           WHERE thread_id = ? AND request_id = ? AND entry_key IS NULL AND text = ?`,
      ).run(entry.key, threadId, requestId, textOf(entry.parts));
    },
    viewOf(threadId, entry) {
      const found = db
        .prepare(
          "SELECT text, lead, is_canopy FROM node_messages WHERE thread_id = ? AND entry_key = ?",
        )
        .get(threadId, entry.key);
      if (found === undefined) return undefined;
      const { text, lead, is_canopy: isCanopy } = SentRowSchema.parse(found);
      const body = lead === null ? text : text.slice(lead.length).trimStart();
      return {
        ...(lead === null ? {} : { lead: leadOf(lead) }),
        body: isCanopy ? readNodeText(body) : { kind: "user" },
      };
    },
    canopyRequests(threadId) {
      const rows = db
        .prepare(
          `SELECT entry_key, request_id FROM node_messages
             WHERE thread_id = ? AND is_canopy = 1 AND entry_key IS NOT NULL`,
        )
        .all(threadId)
        .map((row) => ClaimedRowSchema.parse(row));
      return new Map(rows.map((row) => [row.entry_key, row.request_id]));
    },
    copy({ from, to }) {
      db.prepare(
        `INSERT OR IGNORE INTO node_messages
             (thread_id, request_id, text, lead, is_canopy, entry_key)
           SELECT ?, request_id, text, lead, is_canopy, entry_key FROM node_messages
           WHERE thread_id = ? AND entry_key IS NOT NULL`,
      ).run(to, from);
    },
  };
}
