/**
 * The tree journal store (tree workflow C1). Each entry is its own member of the session-scoped
 * family `canopy.journal`, keyed `<rootId>/<entry id>`, so two nodes appending at once never write
 * the same document. Entries are append-only: an append whose key exists keeps the first value,
 * which makes server-written entries (`commit:<sha>`, `failure:<run>`) idempotent across restarts.
 *
 * Reads scan the family's records (keys only), keep the root's prefix, and read only those values.
 */
import type { Context } from "@earendil-works/chord/context";
import {
  defineDocFamily,
  type DocumentReader,
  type Harness,
  type Storage,
  type Tx,
} from "@earendil-works/pi-durable";
import {
  type JournalEntry,
  JournalEntrySchema,
  type JournalEntryType,
  type Note,
} from "@pi-canopy/shared/journal/journal";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { scanSessionFamily } from "@/lib/durable/scan-session-family";

export const JOURNAL_KIND = "canopy.journal";

/** `canopy.journal`, keyed by {@link journalKey}. */
export const JournalEntries = defineDocFamily<JournalEntry, JournalEntry>({
  kind: JOURNAL_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => true,
});

export function journalKey(rootId: string, id: string): string {
  return `${rootId}/${id}`;
}

/** The note `finish` stored for `row` (K1a); undefined when it has none or it is unreadable. */
export async function readNote(
  read: DocumentReader,
  row: Pick<ThreadDoc, "rootId" | "noteId">,
  context: Context,
): Promise<Note | undefined> {
  if (row.noteId === undefined) return undefined;
  const stored = await read.snapshot(JournalEntries, journalKey(row.rootId, row.noteId), context);
  const entry = JournalEntrySchema.safeParse(stored);
  return entry.success && entry.data.type === "note" ? entry.data.note : undefined;
}

export type AppendResult = {
  /** False when an entry with this id was already stored; `entry` is then the stored one. */
  readonly appended: boolean;
  readonly entry: JournalEntry;
};

/**
 * Append `entry` inside the caller's commit, so a server-written entry lands with the change it
 * records. Throws on an entry the schema refuses: every writer is server code, so that is a bug.
 */
export async function appendJournalEntry(tx: Tx, entry: JournalEntry): Promise<AppendResult> {
  const parsed = JournalEntrySchema.parse(entry);
  const stored = await tx.doc(JournalEntries, journalKey(parsed.rootId, parsed.id), parsed);
  const kept = JournalEntrySchema.parse(stored);
  return { appended: sameEntry(kept, parsed), entry: kept };
}

/** Value equality: a stored entry is plain JSON, so its canonical JSON is enough. */
function sameEntry(a: JournalEntry, b: JournalEntry): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export type JournalQuery = {
  readonly rootId: string;
  /** Only entries about or from one of these nodes. */
  readonly nodeIds?: readonly string[];
  readonly types?: readonly JournalEntryType[];
  /** Only entries with `at` at or after this time. */
  readonly since?: number;
};

export type JournalStore = {
  append(entry: JournalEntry): Promise<AppendResult>;
  /** Matching entries, oldest first (by `at`, then id). */
  query(query: JournalQuery): Promise<JournalEntry[]>;
};

export function createJournalStore(input: {
  readonly harness: Harness;
  readonly storage: Storage;
  readonly context: Context;
}): JournalStore {
  const { harness, storage, context } = input;
  return {
    append: (entry) => harness.commit((tx) => appendJournalEntry(tx, entry), context),
    async query(query) {
      const prefix = `${query.rootId}/`;
      const members = await scanSessionFamily({
        storage,
        kind: JOURNAL_KIND,
        context,
        keyFilter: (key) => key.startsWith(prefix),
      });
      const nodeIds = query.nodeIds === undefined ? undefined : new Set(query.nodeIds);
      const types = query.types === undefined ? undefined : new Set(query.types);
      const entries: JournalEntry[] = [];
      for (const member of members) {
        const parsed = JournalEntrySchema.safeParse(member.value);
        if (!parsed.success) continue;
        const entry = parsed.data;
        if (nodeIds !== undefined && (entry.nodeId === undefined || !nodeIds.has(entry.nodeId)))
          continue;
        if (types !== undefined && !types.has(entry.type)) continue;
        if (query.since !== undefined && entry.at < query.since) continue;
        entries.push(entry);
      }
      return entries.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    },
  };
}
