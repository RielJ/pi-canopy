/**
 * `canopy.sqlite`: pi-canopy's own store. Opens `<dataDir>/canopy.sqlite` with `node:sqlite` as a
 * private (0600) file and applies ordered migrations tracked in `schema_migrations`. This module
 * creates no tables beyond that one; features add theirs by appending to the migration list.
 */
import { DatabaseSync } from "node:sqlite";
import { preparePrivateSqliteFile } from "@/lib/private-sqlite-file";

/** How long a statement waits on a lock another connection holds, in milliseconds. */
const BUSY_TIMEOUT_MS = 5_000;

export type Migration = {
  /** Positive and strictly increasing across the list. Never renumber one that has shipped. */
  readonly id: number;
  /** A label for errors and the `schema_migrations` row. */
  readonly name: string;
  /** Runs inside one transaction, which also records the migration; a throw rolls both back. */
  readonly up: (db: DatabaseSync) => void;
};

/** The migrations of the shipped schema, in order. Empty until a feature owns a table. */
export const MIGRATIONS: readonly Migration[] = [];

export class MigrationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "MigrationError";
  }
}

export type Store = {
  readonly db: DatabaseSync;
  /**
   * Runs `fn` in a transaction: commits when it returns, rolls back when it throws (and rethrows).
   * A call inside another becomes a savepoint, so only its own writes roll back. `fn` is
   * synchronous: `node:sqlite` is, and an `await` inside would hold the write lock open.
   */
  transaction<T>(fn: (db: DatabaseSync) => T): T;
  /** Idempotent. */
  close(): void;
};

function checkMigrations(migrations: readonly Migration[]): void {
  let previous = 0;
  for (const migration of migrations) {
    if (!Number.isInteger(migration.id) || migration.id <= previous) {
      throw new MigrationError(
        `migration ${migration.id} (${migration.name}) must have an id above ${previous}`,
      );
    }
    previous = migration.id;
  }
}

/** Runs `fn` in `BEGIN IMMEDIATE` at depth 0 and in a savepoint below it. */
function makeTransaction(db: DatabaseSync): Store["transaction"] {
  let depth = 0;
  return <T>(fn: (db: DatabaseSync) => T): T => {
    const savepoint = `canopy_tx_${depth}`;
    db.exec(depth === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${savepoint}`);
    depth += 1;
    try {
      const result = fn(db);
      depth -= 1;
      db.exec(depth === 0 ? "COMMIT" : `RELEASE ${savepoint}`);
      return result;
    } catch (error) {
      depth -= 1;
      db.exec(depth === 0 ? "ROLLBACK" : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
      throw error;
    }
  };
}

function appliedIds(db: DatabaseSync): Set<number> {
  const ids = new Set<number>();
  for (const row of db.prepare("SELECT id FROM schema_migrations").iterate()) {
    const id = row["id"];
    if (typeof id === "number") ids.add(id);
  }
  return ids;
}

function migrate({
  db,
  transaction,
  migrations,
}: {
  db: DatabaseSync;
  transaction: Store["transaction"];
  migrations: readonly Migration[];
}): void {
  db.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       id INTEGER PRIMARY KEY,
       name TEXT NOT NULL,
       applied_at TEXT NOT NULL
     ) STRICT`,
  );
  const applied = appliedIds(db);
  const known = new Set(migrations.map((migration) => migration.id));
  for (const id of applied) {
    if (!known.has(id)) {
      throw new MigrationError(
        `canopy.sqlite has migration ${id}, which this build does not know: it was written by a newer version`,
      );
    }
  }
  for (const migration of migrations) {
    if (applied.has(migration.id)) continue;
    try {
      transaction((tx) => {
        migration.up(tx);
        tx.prepare("INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)").run(
          migration.id,
          migration.name,
          new Date().toISOString(),
        );
      });
    } catch (error) {
      throw new MigrationError(`migration ${migration.id} (${migration.name}) failed`, {
        cause: error,
      });
    }
  }
}

/**
 * Opens (creating it, owner-only, when missing) the store at `path` and applies every pending
 * migration. A migration that throws rolls back and fails the open; the database stays on the last
 * good migration.
 */
export async function openStore({
  path,
  migrations = MIGRATIONS,
}: {
  path: string;
  migrations?: readonly Migration[];
}): Promise<Store> {
  checkMigrations(migrations);
  await preparePrivateSqliteFile(path);
  const db = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");
    const transaction = makeTransaction(db);
    migrate({ db, transaction, migrations });
    return {
      db,
      transaction,
      close: () => {
        if (db.isOpen) db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
