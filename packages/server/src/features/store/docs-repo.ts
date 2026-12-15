/**
 * The `docs` table: today's `canopy.*` documents for pi-engine trees, one row per
 * (kind, scope, key), stored as JSON and validated with the document's zod schema on every read and
 * write. Writes are optimistic: the caller names the version it read, and a different stored
 * version throws `DocVersionConflict` instead of overwriting someone else's write.
 */
import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import type { StoreTx } from "./open-store";

export type DocSpec<T> = {
  /** The document kind, e.g. `canopy.tasks`. */
  readonly kind: string;
  readonly schema: z.ZodType<T>;
};

/** Where a document lives: `scope` is e.g. a tree or project id, `key` the member in it. */
export type DocAddress = { readonly scope: string; readonly key: string };

export type StoredDoc<T> = {
  readonly key: string;
  readonly value: T;
  /** The row revision, from 1. Pass it back as `expectedVersion` to write over this read. */
  readonly version: number;
  readonly updatedAt: number;
};

export class DocVersionConflict extends Error {
  override readonly name = "DocVersionConflict";
  constructor(
    readonly kind: string,
    readonly address: DocAddress,
    readonly expected: number | null,
    readonly actual: number | null,
  ) {
    super(
      `${kind} ${address.scope}/${address.key}: expected version ${expected ?? "none"}, found ${actual ?? "none"}`,
    );
  }
}

export class DocInvalid extends Error {
  override readonly name = "DocInvalid";
}

export type DocsRepo = {
  read<T>(spec: DocSpec<T>, address: DocAddress): StoredDoc<T> | null;
  /** Every document of `spec.kind` in `scope`, by key. */
  list<T>(spec: DocSpec<T>, scope: string): StoredDoc<T>[];
  /**
   * Create (`expectedVersion: null`) or replace (`expectedVersion` = the version read) a document.
   * Returns the new version.
   */
  write<T>(
    tx: StoreTx,
    spec: DocSpec<T>,
    address: DocAddress,
    write: { value: T; expectedVersion: number | null },
  ): number;
  remove(
    tx: StoreTx,
    spec: DocSpec<unknown>,
    address: DocAddress,
    remove: { expectedVersion: number },
  ): void;
};

type DocRow = { key: string; version: number; json: string; updated_at: number };

function toRow(row: Record<string, unknown> | undefined): DocRow | null {
  if (row === undefined) return null;
  const { key, version, json, updated_at: updatedAt } = row;
  if (
    typeof key !== "string" ||
    typeof version !== "number" ||
    typeof json !== "string" ||
    typeof updatedAt !== "number"
  ) {
    throw new DocInvalid("docs row has unexpected column types");
  }
  return { key, version, json, updated_at: updatedAt };
}

function parse<T>(spec: DocSpec<T>, scope: string, row: DocRow): StoredDoc<T> {
  const result = spec.schema.safeParse(JSON.parse(row.json));
  if (!result.success) {
    throw new DocInvalid(`${spec.kind} ${scope}/${row.key} fails its schema`, {
      cause: result.error,
    });
  }
  return { key: row.key, value: result.data, version: row.version, updatedAt: row.updated_at };
}

function changeKey(kind: string, address: DocAddress): string {
  return `${kind}/${address.scope}/${address.key}`;
}

export function createDocsRepo({
  db,
  now = Date.now,
}: {
  db: DatabaseSync;
  now?: () => number;
}): DocsRepo {
  const selectOne = db.prepare(
    "SELECT key, version, json, updated_at FROM docs WHERE kind = ? AND scope = ? AND key = ?",
  );
  const selectScope = db.prepare(
    "SELECT key, version, json, updated_at FROM docs WHERE kind = ? AND scope = ? ORDER BY key",
  );
  const insert = db.prepare(
    "INSERT INTO docs (kind, scope, key, version, json, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
  );
  const update = db.prepare(
    "UPDATE docs SET version = version + 1, json = ?, updated_at = ? WHERE kind = ? AND scope = ? AND key = ?",
  );
  const deleteOne = db.prepare("DELETE FROM docs WHERE kind = ? AND scope = ? AND key = ?");

  function storedVersion(kind: string, address: DocAddress): number | null {
    return toRow(selectOne.get(kind, address.scope, address.key))?.version ?? null;
  }

  return {
    read(spec, address) {
      const row = toRow(selectOne.get(spec.kind, address.scope, address.key));
      return row === null ? null : parse(spec, address.scope, row);
    },
    list(spec, scope) {
      return selectScope.all(spec.kind, scope).map((raw) => {
        const row = toRow(raw);
        if (row === null) throw new DocInvalid("docs scan returned an empty row");
        return parse(spec, scope, row);
      });
    },
    write(tx, spec, address, { value, expectedVersion }) {
      const checked = spec.schema.safeParse(value);
      if (!checked.success) {
        throw new DocInvalid(`${spec.kind} ${address.scope}/${address.key} fails its schema`, {
          cause: checked.error,
        });
      }
      const json = JSON.stringify(checked.data);
      const actual = storedVersion(spec.kind, address);
      if (actual !== expectedVersion) {
        throw new DocVersionConflict(spec.kind, address, expectedVersion, actual);
      }
      if (actual === null) {
        insert.run(spec.kind, address.scope, address.key, json, now());
        tx.changed({ table: "docs", key: changeKey(spec.kind, address), op: "insert" });
        return 1;
      }
      update.run(json, now(), spec.kind, address.scope, address.key);
      tx.changed({ table: "docs", key: changeKey(spec.kind, address), op: "update" });
      return actual + 1;
    },
    remove(tx, spec, address, { expectedVersion }) {
      const actual = storedVersion(spec.kind, address);
      if (actual !== expectedVersion) {
        throw new DocVersionConflict(spec.kind, address, expectedVersion, actual);
      }
      deleteOne.run(spec.kind, address.scope, address.key);
      tx.changed({ table: "docs", key: changeKey(spec.kind, address), op: "delete" });
    },
  };
}
