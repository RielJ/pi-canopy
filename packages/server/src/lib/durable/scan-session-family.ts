import type { Context } from "@earendil-works/chord/context";
import type { Cursor, JsonObject, Storage } from "@earendil-works/pi-durable";

/** One live member of a session-scoped document family, as stored. */
export type SessionFamilyMember = {
  readonly key: string;
  readonly version: number;
  /** Unvalidated stored value; the caller parses it into its own type. */
  readonly value: JsonObject;
};

/**
 * Every live member of the session-scoped document family `kind`, read straight from Storage.
 *
 * `Storage.scanDocuments` returns `DocumentRecord`s without values (`dist/types.d.ts:1232`), so each
 * member costs one `Storage.document(id, "current")` read (`dist/types.d.ts:1230`). Reads Storage
 * directly, so a value held in a deferred commit (`CommitPersistence`) is not seen; only conversation
 * documents can be deferred, so session families are always current.
 */
export async function scanSessionFamily(input: {
  readonly storage: Storage;
  readonly kind: string;
  readonly context: Context;
  readonly pageSize?: number;
  /** Read only members whose key passes; skipped members cost no value read. */
  readonly keyFilter?: (key: string) => boolean;
}): Promise<SessionFamilyMember[]> {
  const { storage, kind, context } = input;
  const pageSize = input.pageSize ?? 500;
  const members: SessionFamilyMember[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanDocuments(
      { scope: { kind: "session" }, at: "current", kind },
      pageSize,
      cursor,
      context,
    );
    for (const record of page.items) {
      if (record.key === undefined) continue;
      if (input.keyFilter !== undefined && !input.keyFilter(record.key)) continue;
      const stored = await storage.document(record.id, "current", context);
      if (stored === undefined) continue;
      members.push({ key: record.key, version: stored.version, value: stored.value });
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return members;
}
