/**
 * `canopy.sqlite` schema migrations: an ordered array applied under `PRAGMA user_version`. Migration
 * N moves the database from version N-1 to N inside one transaction, so a crash leaves the database
 * at a whole version. Append new migrations; never edit or reorder a shipped one.
 */
import type { DatabaseSync } from "node:sqlite";

export type Migration = {
  /** 1-based and contiguous: the database's `user_version` after this migration. */
  readonly version: number;
  readonly name: string;
  readonly up: (db: DatabaseSync) => void;
};

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "docs",
    up(db) {
      // `version` is the row's revision for optimistic writes, not the document schema version.
      db.exec(`
        CREATE TABLE docs (
          kind TEXT NOT NULL,
          scope TEXT NOT NULL,
          key TEXT NOT NULL,
          version INTEGER NOT NULL CHECK (version >= 1),
          json TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (kind, scope, key)
        ) STRICT, WITHOUT ROWID;
      `);
    },
  },
  {
    version: 2,
    name: "terminal_tabs",
    up(db) {
      // A rowid table: the rowid is the tab's conversation number in its thread view.
      db.exec(`
        CREATE TABLE terminal_tabs (
          id TEXT NOT NULL UNIQUE,
          -- The create request's id: a retried create returns the same tab.
          request_id TEXT NOT NULL UNIQUE,
          project_id TEXT NOT NULL,
          cwd TEXT NOT NULL,
          session_file TEXT,
          title TEXT NOT NULL,
          model_provider TEXT,
          model_id TEXT,
          thinking TEXT,
          created_at INTEGER NOT NULL,
          last_active_at INTEGER NOT NULL,
          closed_at INTEGER,
          CHECK ((model_provider IS NULL) = (model_id IS NULL))
        ) STRICT;
        CREATE INDEX terminal_tabs_open ON terminal_tabs (project_id, created_at)
          WHERE closed_at IS NULL;
      `);
    },
  },
];

export class MigrationError extends Error {
  override readonly name = "MigrationError";
}

function userVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get();
  const value = row?.["user_version"];
  if (typeof value !== "number") throw new MigrationError("PRAGMA user_version returned no number");
  return value;
}

function checkOrder(migrations: readonly Migration[]): void {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new MigrationError(
        `migration "${migration.name}" has version ${migration.version}; expected ${index + 1}`,
      );
    }
  });
}

/**
 * Bring `db` up to the last migration. Returns the versions applied; an up-to-date database applies
 * none. A database newer than this build (a downgrade) throws instead of guessing.
 */
export function applyMigrations(
  db: DatabaseSync,
  migrations: readonly Migration[] = MIGRATIONS,
): number[] {
  checkOrder(migrations);
  const current = userVersion(db);
  if (current > migrations.length) {
    throw new MigrationError(
      `canopy.sqlite is at schema version ${current}, newer than this build's ${migrations.length}`,
    );
  }
  const applied: number[] = [];
  for (const migration of migrations.slice(current)) {
    db.exec("BEGIN IMMEDIATE");
    try {
      migration.up(db);
      // PRAGMA takes no bound parameters; the version is a checked integer.
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw new MigrationError(`migration ${migration.version} "${migration.name}" failed`, {
        cause: error,
      });
    }
    applied.push(migration.version);
  }
  return applied;
}
