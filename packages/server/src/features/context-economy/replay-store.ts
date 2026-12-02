/**
 * Read-only access to a copy of the harness file, shared by the M3 replay CLIs
 * (`compaction/replay-cli.ts`, `masking/replay-cli.ts`). The live server's file is only copied,
 * never opened.
 */
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Cursor, EntryRecord, Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

/** Copies the database and its WAL files, so a live server's file is only read. */
async function copyDatabase(db: string): Promise<{ path: string; dispose: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "pi-canopy-replay-"));
  const path = join(dir, basename(db));
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(db + suffix)) await copyFile(db + suffix, path + suffix);
  }
  return { path, dispose: () => rm(dir, { recursive: true, force: true }) };
}

/** Runs `use` on storage opened over a copy of `db`, then closes it and deletes the copy. */
export async function withStoreCopy<T>(
  db: string,
  use: (storage: Storage) => Promise<T>,
): Promise<T> {
  const copy = await copyDatabase(db);
  const storage = await openNodeSqliteStorage(copy.path);
  try {
    return await use(storage);
  } finally {
    await storage.close(BACKGROUND_CONTEXT);
    await copy.dispose();
  }
}

/** Every conversation id in the store. */
export async function conversationIds(storage: Storage): Promise<ConversationId[]> {
  const ids: ConversationId[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanConversations({}, 500, cursor, BACKGROUND_CONTEXT);
    for (const conversation of page.items) ids.push(conversation.id);
    cursor = page.next;
  } while (cursor !== undefined);
  return ids;
}

/** Every entry `conversationId` sees, a fork's inherited ones included, oldest first. */
export async function visibleEntries(
  storage: Storage,
  conversationId: ConversationId,
): Promise<EntryRecord[]> {
  const out: EntryRecord[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanEntries(
      { conversationId, order: "ascending" },
      1_000,
      cursor,
      BACKGROUND_CONTEXT,
    );
    out.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined);
  return out;
}
