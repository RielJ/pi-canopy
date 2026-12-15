/**
 * `<dataDir>/canopy.sqlite`: the pi engine's store (plan "Store"). The server is the only writer;
 * hosts never open it. WAL, foreign keys on, migrations applied on open. Every write goes through
 * `transaction`, which tells change listeners after the commit and nothing after a rollback.
 */
import { DatabaseSync } from "node:sqlite";
import { preparePrivateSqliteFile } from "@/lib/private-sqlite-file";
import {
  type ChangeEmitter,
  type ChangeListener,
  createChangeEmitter,
  type StoreChange,
} from "./change-emitter";
import { applyMigrations, MIGRATIONS, type Migration } from "./migrations";

/** The handle a transaction body writes through. Valid only while the body runs. */
export type StoreTx = {
  readonly db: DatabaseSync;
  /** Record a row change; listeners hear it once the outermost transaction commits. */
  changed(change: StoreChange): void;
};

export type Store = {
  /** For reads. Writes go through `transaction`. */
  readonly db: DatabaseSync;
  /**
   * Run `body` in one transaction (`BEGIN IMMEDIATE`). A nested call becomes a savepoint: if it
   * throws, only its writes and changes roll back. `body` must be synchronous; returning a promise
   * rolls back and throws, since the commit would otherwise run before the awaited writes.
   */
  transaction<T>(body: (tx: StoreTx) => T): T;
  subscribe(listener: ChangeListener): () => void;
  close(): void;
};

export class StoreError extends Error {
  override readonly name = "StoreError";
}

export const IN_MEMORY = ":memory:";

function isThenable(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}

function createStore(db: DatabaseSync, emitter: ChangeEmitter): Store {
  let pending: StoreChange[] = [];
  let depth = 0;
  const tx: StoreTx = {
    db,
    changed(change) {
      if (depth === 0) throw new StoreError("store change recorded outside a transaction");
      pending.push(change);
    },
  };

  function transaction<T>(body: (tx: StoreTx) => T): T {
    const savepoint = depth === 0 ? null : `sp_${depth}`;
    const mark = pending.length;
    db.exec(savepoint === null ? "BEGIN IMMEDIATE" : `SAVEPOINT ${savepoint}`);
    depth += 1;
    let result: T;
    try {
      result = body(tx);
      if (isThenable(result)) {
        throw new StoreError("a store transaction body returned a promise; it must be synchronous");
      }
    } catch (error) {
      depth -= 1;
      pending.length = mark;
      if (savepoint === null) {
        db.exec("ROLLBACK");
      } else {
        db.exec(`ROLLBACK TO ${savepoint}`);
        db.exec(`RELEASE ${savepoint}`);
      }
      throw error;
    }
    depth -= 1;
    if (savepoint !== null) {
      db.exec(`RELEASE ${savepoint}`);
      return result;
    }
    try {
      db.exec("COMMIT");
    } catch (error) {
      pending = [];
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
    const committed = pending;
    pending = [];
    emitter.emit(committed);
    return result;
  }

  return {
    db,
    transaction,
    subscribe: (listener) => emitter.subscribe(listener),
    close() {
      if (depth > 0) throw new StoreError("cannot close the store inside a transaction");
      db.close();
    },
  };
}

/**
 * Open (creating if needed) the store at `path`, owner-only, and migrate it. `IN_MEMORY` opens a
 * private in-memory store for tests.
 */
export async function openStore({
  path,
  onListenerError,
  migrations = MIGRATIONS,
}: {
  path: string;
  onListenerError: (error: unknown) => void;
  migrations?: readonly Migration[];
}): Promise<Store> {
  if (path !== IN_MEMORY) await preparePrivateSqliteFile(path);
  const db = new DatabaseSync(path);
  try {
    if (path !== IN_MEMORY) db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec("PRAGMA busy_timeout = 5000");
    applyMigrations(db, migrations);
  } catch (error) {
    db.close();
    throw error;
  }
  return createStore(db, createChangeEmitter({ onListenerError }));
}
