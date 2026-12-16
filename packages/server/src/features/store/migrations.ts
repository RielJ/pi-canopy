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
  {
    version: 3,
    name: "cards",
    up(db) {
      // The rowid is the card number ("awaiting card #12"); AUTOINCREMENT never reuses one.
      db.exec(`
        CREATE TABLE cards (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          owner_kind TEXT NOT NULL CHECK (owner_kind IN ('node', 'terminal')),
          -- The tab id or node id.
          owner_id TEXT NOT NULL,
          owner TEXT NOT NULL,
          -- The host session that asked.
          session_key TEXT NOT NULL,
          -- An extension dialog's id: a host that resends the dialog gets the same card.
          dialog_id TEXT UNIQUE,
          source TEXT NOT NULL CHECK (source IN ('canopy', 'extension')),
          kind TEXT NOT NULL,
          payload TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('open', 'answered', 'withdrawn')),
          answer TEXT,
          answer_request_id TEXT,
          -- 1 when the answer reached a session still waiting; 0 when it resumed a parked one.
          delivered_live INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          hold_until INTEGER,
          closed_at INTEGER,
          CHECK ((state = 'answered') = (answer IS NOT NULL)),
          CHECK ((state = 'open') = (closed_at IS NULL))
        ) STRICT;
        CREATE INDEX cards_open ON cards (session_key) WHERE state = 'open';
        CREATE INDEX cards_owner ON cards (owner_kind, owner_id, id);
      `);
    },
  },
  {
    version: 4,
    name: "terminal_tabs.resumed",
    up(db) {
      // 1 when the tab opened a session file it did not create (History). Such a file may be a
      // terminal `pi`'s, so each open checks for one first.
      db.exec("ALTER TABLE terminal_tabs ADD COLUMN resumed INTEGER NOT NULL DEFAULT 0");
    },
  },
  {
    version: 5,
    name: "deny_lists",
    up(db) {
      // One row per host class the user edited in Settings; a class with no row uses canopy's
      // defaults, so new defaults reach users who never edited the list.
      db.exec(`
        CREATE TABLE deny_lists (
          host_class TEXT PRIMARY KEY CHECK (host_class IN ('interactive', 'tree')),
          -- JSON array of { extension, reason, origin }.
          entries TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    version: 6,
    name: "trees_nodes",
    up(db) {
      // Pi-engine trees (option1-rewrite.md R4). A tree's id is its number, above every legacy
      // (Durable) tree's id when it was created; its engine never changes. Nodes are numbered 1..N
      // in their tree, the root being 1.
      db.exec(`
        CREATE TABLE trees (
          id INTEGER PRIMARY KEY,
          project_id TEXT NOT NULL,
          engine TEXT NOT NULL CHECK (engine IN ('durable', 'pi', 'archive')),
          title TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))
        ) STRICT;
        CREATE INDEX trees_project ON trees (project_id, created_at);
        CREATE TRIGGER trees_engine_fixed BEFORE UPDATE OF engine ON trees
          WHEN NEW.engine IS NOT OLD.engine
          BEGIN SELECT RAISE(ABORT, 'engine_fixed: a tree''s engine is fixed at creation'); END;

        CREATE TABLE nodes (
          id TEXT PRIMARY KEY,
          tree_id INTEGER NOT NULL REFERENCES trees (id),
          node_no INTEGER NOT NULL CHECK (node_no >= 1),
          parent_id TEXT REFERENCES nodes (id),
          role TEXT NOT NULL,
          title TEXT NOT NULL,
          cwd TEXT,
          session_file TEXT,
          host_id TEXT,
          status TEXT NOT NULL DEFAULT 'idle'
            CHECK (status IN ('running', 'waiting', 'idle', 'closed', 'interrupted')),
          created_at INTEGER NOT NULL,
          UNIQUE (tree_id, node_no),
          CHECK ((node_no = 1) = (parent_id IS NULL))
        ) STRICT, WITHOUT ROWID;
        CREATE INDEX nodes_parent ON nodes (parent_id);
        CREATE TRIGGER nodes_parent_same_tree BEFORE INSERT ON nodes
          WHEN NEW.parent_id IS NOT NULL
            AND NEW.tree_id IS NOT (SELECT tree_id FROM nodes WHERE id = NEW.parent_id)
          BEGIN SELECT RAISE(ABORT, 'parent_other_tree: a node''s parent is in its tree'); END;
        CREATE TRIGGER nodes_reparent_same_tree BEFORE UPDATE OF parent_id ON nodes
          WHEN NEW.parent_id IS NOT NULL
            AND NEW.tree_id IS NOT (SELECT tree_id FROM nodes WHERE id = NEW.parent_id)
          BEGIN SELECT RAISE(ABORT, 'parent_other_tree: a node''s parent is in its tree'); END;
        CREATE TRIGGER nodes_number_fixed BEFORE UPDATE OF tree_id, node_no ON nodes
          WHEN NEW.tree_id IS NOT OLD.tree_id OR NEW.node_no IS NOT OLD.node_no
          BEGIN SELECT RAISE(ABORT, 'node_fixed: a node keeps its tree and number'); END;

        -- What new trees in a project run on (Settings). No row: durable.
        CREATE TABLE project_engines (
          project_id TEXT PRIMARY KEY,
          engine TEXT NOT NULL CHECK (engine IN ('durable', 'pi')),
          updated_at INTEGER NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    version: 7,
    name: "outbox_tool_results",
    up(db) {
      // `outbox`: every message to a node's session, written in the transaction that caused it and
      // sent after the commit. `request_id` makes a resend a no-op on the host.
      // `tool_results`: canopy tool calls, written in the same transaction as the tool's effects,
      // so a replayed call returns the stored result instead of running again. `started` marks an
      // unsafe call in flight: a replay of it after a crash returns an error.
      db.exec(`
        CREATE TABLE outbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          node_id TEXT NOT NULL,
          request_id TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL
            CHECK (kind IN ('prompt', 'steer', 'followUp', 'open', 'fork', 'close')),
          payload TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'failed')),
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX outbox_pending ON outbox (state, id);

        CREATE TABLE tool_results (
          node_id TEXT NOT NULL,
          tool_call_id TEXT NOT NULL,
          name TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('started', 'done')),
          result_json TEXT,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (node_id, tool_call_id),
          CHECK ((state = 'done') = (result_json IS NOT NULL))
        ) STRICT, WITHOUT ROWID;
      `);
    },
  },
  {
    version: 8,
    name: "usage",
    up(db) {
      // `usage`: the spend ledger, one row per model request of a pi node or Terminal tab, keyed by
      // the session entry id of its assistant message so the live record and a backfill from the
      // session file write the same row. Spend is tracked, never blocking (R7). `complete = 0`
      // marks a turn whose spend is partly unmeasured (an extension's own model calls). `tools`
      // is the JSON array of the tool names the request called, for the side panel's counts.
      db.exec(`
        CREATE TABLE usage (
          owner_kind TEXT NOT NULL CHECK (owner_kind IN ('node', 'terminal')),
          owner_id TEXT NOT NULL,
          turn_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          model TEXT NOT NULL,
          input INTEGER NOT NULL,
          output INTEGER NOT NULL,
          cache_read INTEGER NOT NULL,
          cache_write INTEGER NOT NULL,
          cost REAL NOT NULL,
          complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
          tools TEXT NOT NULL,
          at INTEGER NOT NULL,
          PRIMARY KEY (owner_kind, owner_id, turn_id)
        ) STRICT, WITHOUT ROWID;
      `);
    },
  },
  {
    version: 9,
    name: "nodes.fork",
    up(db) {
      // A forked node (S34): its first session is a copy of `fork_from` (the parent's session
      // file) up to the pi entry `fork_leaf`, or to its newest entry when null. `request_id` is the
      // fork request that created it, so a retried request finds it instead of forking again.
      db.exec(`
        ALTER TABLE nodes ADD COLUMN fork_from TEXT;
        ALTER TABLE nodes ADD COLUMN fork_leaf TEXT;
        ALTER TABLE nodes ADD COLUMN request_id TEXT;
        CREATE UNIQUE INDEX nodes_request ON nodes (request_id) WHERE request_id IS NOT NULL;
      `);
    },
  },
  {
    version: 10,
    name: "archive",
    up(db) {
      // Read-only snapshots of the Durable trees (S45). One `archive_trees` row per root, holding
      // the root's list rows and graph nodes and edges as the server last served them;
      // `archive_threads` holds each thread's whole view, the `thread` topic's first value.
      // `entries` is the view's entry count, checked against Durable's at export.
      db.exec(`
        CREATE TABLE archive_trees (
          root_id TEXT PRIMARY KEY,
          project_id TEXT,
          title TEXT NOT NULL,
          rows TEXT NOT NULL,
          nodes TEXT NOT NULL,
          edges TEXT NOT NULL,
          exported_at INTEGER NOT NULL
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE archive_threads (
          thread_id TEXT PRIMARY KEY,
          root_id TEXT NOT NULL REFERENCES archive_trees (root_id) ON DELETE CASCADE,
          view TEXT NOT NULL,
          entries INTEGER NOT NULL CHECK (entries >= 0)
        ) STRICT, WITHOUT ROWID;
        CREATE INDEX archive_threads_root ON archive_threads (root_id);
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
