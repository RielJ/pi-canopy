/**
 * `canopy.sqlite`: pi-canopy's own store. Opens `<dataDir>/canopy.sqlite` with `node:sqlite` as a
 * private (0600) file and applies ordered migrations tracked in `schema_migrations`. This module
 * creates no tables beyond that one; features add theirs by appending to the migration list.
 */
import { DatabaseSync } from "node:sqlite";
import { preparePrivateSqliteFile } from "@/lib/private-sqlite-file";
import { givePlaces } from "./places-migration";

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
export const MIGRATIONS: readonly Migration[] = [
  {
    // Trees, threads and their dependencies (CP6a, `features/trees/records/thread-records.ts`),
    // plus the per-route request replay table of the tree routes. A tree's `harness` is set on
    // create and never changes; the trigger refuses an update that tries.
    id: 1,
    name: "trees-and-threads",
    up: (db) => {
      db.exec(`
        CREATE TABLE trees (
          id TEXT PRIMARY KEY,
          harness TEXT NOT NULL,
          project_id TEXT,
          repo_path TEXT NOT NULL,
          base_branch TEXT NOT NULL,
          base_sha TEXT NOT NULL,
          title TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          closed_outcome TEXT,
          closed_reason TEXT,
          closed_at INTEGER
        ) STRICT;
        CREATE TRIGGER trees_harness_immutable BEFORE UPDATE OF harness ON trees
          WHEN NEW.harness IS NOT OLD.harness
          BEGIN SELECT RAISE(ABORT, 'a tree''s harness is immutable'); END;
        CREATE TABLE threads (
          id TEXT PRIMARY KEY,
          tree_id TEXT NOT NULL REFERENCES trees(id) ON DELETE CASCADE,
          parent_id TEXT REFERENCES threads(id),
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          mode TEXT NOT NULL,
          lifecycle TEXT NOT NULL,
          archived INTEGER NOT NULL DEFAULT 0,
          tags TEXT NOT NULL DEFAULT '[]',
          run_settings TEXT NOT NULL DEFAULT '{}',
          brief TEXT,
          worktree_path TEXT,
          session_id TEXT,
          message_count INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          last_activity_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX threads_tree ON threads(tree_id);
        CREATE TABLE thread_deps (
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          depends_on TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          PRIMARY KEY (thread_id, depends_on)
        ) STRICT;
        CREATE TABLE request_replays (
          route TEXT NOT NULL,
          request_id TEXT NOT NULL,
          response TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (route, request_id)
        ) STRICT;
      `);
    },
  },
  {
    // Worktrees core created (CP6c, `features/trees/worktrees/worktree-records.ts`). The row is the
    // marker that core made the folder (CL-3). No foreign key to `threads`: the startup sweep also
    // handles a record whose thread no longer exists (CL-5).
    id: 2,
    name: "worktrees",
    up: (db) => {
      db.exec(`
        CREATE TABLE worktrees (
          thread_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          tree_id TEXT NOT NULL,
          path TEXT NOT NULL,
          repo_path TEXT NOT NULL,
          branch TEXT,
          base_sha TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          touched_at INTEGER NOT NULL,
          landed_at INTEGER,
          removed_at INTEGER,
          kept_reason TEXT,
          PRIMARY KEY (thread_id, kind)
        ) STRICT;
        CREATE INDEX worktrees_tree ON worktrees(tree_id);
      `);
    },
  },
  {
    // Close, reopen and graft (CP6c, `features/trees/close`, `features/trees/graft`). `tree_closes`
    // holds what the last Close did (its request id, WIP commits, worktrees it could not remove)
    // while the tree is closed; `tree_reopens` the request id of the last Reopen, so a repeat is
    // answered; `grafts` where a tree's feature branch stands against its base branch.
    id: 3,
    name: "close-and-graft",
    up: (db) => {
      db.exec(`
        CREATE TABLE tree_closes (
          tree_id TEXT PRIMARY KEY,
          request_id TEXT NOT NULL,
          wip_commits TEXT NOT NULL,
          worktree_failures TEXT NOT NULL
        ) STRICT;
        CREATE TABLE tree_reopens (
          tree_id TEXT PRIMARY KEY,
          request_id TEXT NOT NULL
        ) STRICT;
        CREATE TABLE grafts (
          tree_id TEXT PRIMARY KEY,
          state TEXT NOT NULL,
          conflict_files TEXT NOT NULL,
          squash_commit TEXT,
          squash_branches TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    // Node roles and canopy tool calls (CP6d, `features/trees/roles`, `features/trees/tools`). A
    // `tool_calls` row answers a replayed call. Harness call ids are unique within one session, so
    // the node is part of the key.
    id: 4,
    name: "roles-and-tool-calls",
    up: (db) => {
      db.exec(`
        ALTER TABLE threads ADD COLUMN role TEXT NOT NULL DEFAULT 'build';
        UPDATE threads SET role = CASE WHEN parent_id IS NULL THEN 'lead' ELSE mode END;
        CREATE TABLE tool_calls (
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          call_id TEXT NOT NULL,
          tool TEXT NOT NULL,
          state TEXT NOT NULL,
          result_kind TEXT,
          result_text TEXT,
          started_at INTEGER NOT NULL,
          PRIMARY KEY (thread_id, call_id)
        ) STRICT;
      `);
    },
  },
  {
    // Children of a lead node (CP6d, `features/trees/children`): their place in the start order
    // and the paths they own; and canopy's messages to nodes until a session took them
    // (`features/trees/sessions/node-outbox.ts`).
    id: 5,
    name: "children-and-node-outbox",
    up: (db) => {
      db.exec(`
        ALTER TABLE threads ADD COLUMN child_order INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE threads ADD COLUMN owns TEXT NOT NULL DEFAULT '[]';
        CREATE TABLE node_outbox (
          key TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          text TEXT NOT NULL,
          created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX node_outbox_thread ON node_outbox (thread_id);
      `);
    },
  },
  {
    // When a child last reported (CP6d, `features/trees/children/settle.ts`): it is done once it is
    // quiet, which can be after a restart.
    id: 6,
    name: "child-reported-at",
    up: (db) => {
      db.exec("ALTER TABLE threads ADD COLUMN reported_at INTEGER;");
    },
  },
  {
    // What canopy told an open child, or its parent about it (CP6e,
    // `features/trees/children/child-notes.ts`). An id is never reused: it is part of a message key.
    id: 7,
    name: "child-notes",
    up: (db) => {
      db.exec(`
        CREATE TABLE child_notes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX child_notes_thread ON child_notes (thread_id, kind);
      `);
    },
  },
  {
    // Discuss nodes that asked for a worktree and are not in it yet (CP6h,
    // `features/trees/editing/start-editing.ts`).
    id: 8,
    name: "editing-moves",
    up: (db) => {
      db.exec(`
        CREATE TABLE editing_moves (
          thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
          requested_at INTEGER NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    // Paths a node changed that another node owns, and which side was told (CP6h,
    // `features/trees/owns/owns-check.ts`).
    id: 9,
    name: "owns-notices",
    up: (db) => {
      db.exec(`
        CREATE TABLE owns_notices (
          id INTEGER PRIMARY KEY,
          writer_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          owner_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          path TEXT NOT NULL,
          owner_told INTEGER NOT NULL DEFAULT 0,
          writer_told INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          UNIQUE (writer_id, owner_id, path)
        ) STRICT;
        CREATE INDEX owns_notices_owner ON owns_notices (owner_id);
      `);
    },
  },
  {
    // Questions and approvals that wait for the user, and their answers (CP6g,
    // `features/trees/cards/card-store.ts`). `source_key` names what opened the card.
    id: 10,
    name: "cards",
    up: (db) => {
      db.exec(`
        CREATE TABLE cards (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          source_key TEXT NOT NULL UNIQUE,
          card TEXT NOT NULL,
          purpose TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('open', 'answered', 'withdrawn')),
          answer TEXT,
          delivery TEXT,
          answered_at INTEGER,
          answered_from TEXT,
          created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX cards_thread ON cards (thread_id, state);
      `);
    },
  },
  {
    // Questions between nodes (CP6g, `features/trees/asks/ask-store.ts`). `to_id` null: the user
    // answers. `last_node_id` is the last node that got it, `handed_from` the one it was meant for.
    id: 11,
    name: "asks",
    up: (db) => {
      db.exec(`
        CREATE TABLE asks (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          question TEXT NOT NULL,
          to_id TEXT,
          handed_from TEXT,
          last_node_id TEXT,
          reminded INTEGER NOT NULL DEFAULT 0,
          state TEXT NOT NULL CHECK (state IN ('open', 'answered', 'withdrawn')),
          answer TEXT,
          answered_by TEXT,
          answered_from TEXT,
          answered_at INTEGER,
          created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX asks_thread ON asks (thread_id, state);
        CREATE INDEX asks_to ON asks (to_id, state);
      `);
    },
  },
  {
    // Projects with their settings, and the global settings (CP8b,
    // `features/settings/settings-store.ts`). A removed project keeps its row, so adding its path
    // again restores it.
    id: 12,
    name: "projects-and-settings",
    up: (db) => {
      db.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          path TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          base_branch TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER NOT NULL,
          removed_at INTEGER,
          settings TEXT NOT NULL
        ) STRICT;
        CREATE TABLE global_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          settings TEXT NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    // Each harness's small model and deny lists (CP8b, `features/settings/settings-store.ts`).
    id: 13,
    name: "harness-settings",
    up: (db) => {
      db.exec(`
        CREATE TABLE harness_settings (
          harness TEXT PRIMARY KEY,
          settings TEXT NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    // Tasks and their write replays (CP8d, `features/tasks/task-records.ts`). `seq` is creation
    // order. No foreign key to `threads`: a task whose thread is gone still lists. `taken_by`
    // mirrors the stored task's `takenBy` for the lookup by thread.
    id: 14,
    name: "tasks",
    up: (db) => {
      db.exec(`
        CREATE TABLE tasks (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE,
          project_id TEXT NOT NULL,
          slug TEXT NOT NULL,
          taken_by TEXT,
          data TEXT NOT NULL,
          UNIQUE (project_id, slug)
        ) STRICT;
        CREATE INDEX tasks_project ON tasks (project_id, seq);
        CREATE INDEX tasks_taken_by ON tasks (taken_by);
        CREATE TABLE task_replays (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          request_id TEXT NOT NULL UNIQUE,
          task_id TEXT NOT NULL,
          outcome TEXT NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    // Which nodes' results the user pulled into a node (CP8c2, `features/trees/pulls/pull-records.ts`).
    // `request_id` and `digest` are the last pull's: its request and its text's hash.
    id: 15,
    name: "pulls",
    up: (db) => {
      db.exec(`
        CREATE TABLE pulls (
          target_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          source_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          digest TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (target_id, source_id)
        ) STRICT;
      `);
    },
  },
  {
    // Terminal tabs (CP8g, replaced by sessions): plain harness sessions in a project's
    // checkout, with no thread or tree row. `resumed`: the session file came from History. A closed
    // tab keeps its row, so its create request never opens a second one.
    id: 16,
    name: "terminal_tabs",
    up: (db) => {
      db.exec(`
        CREATE TABLE terminal_tabs (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE,
          request_id TEXT NOT NULL UNIQUE,
          project_id TEXT NOT NULL,
          cwd TEXT NOT NULL,
          session_file TEXT,
          resumed INTEGER NOT NULL CHECK (resumed IN (0, 1)),
          title TEXT NOT NULL,
          model_provider TEXT,
          model_id TEXT,
          thinking TEXT,
          created_at INTEGER NOT NULL,
          last_active_at INTEGER NOT NULL,
          closed_at INTEGER
        ) STRICT;
        CREATE INDEX terminal_tabs_project ON terminal_tabs (project_id, closed_at);
      `);
    },
  },
  {
    // Titles and suggested tags (CP8e, `features/trees/titles`, `features/trees/tags`). Threads
    // from before this keep their title.
    id: 17,
    name: "thread_titles_and_tags",
    up: (db) => {
      db.exec(`
        ALTER TABLE threads ADD COLUMN title_is_placeholder INTEGER NOT NULL DEFAULT 0
          CHECK (title_is_placeholder IN (0, 1));
        ALTER TABLE threads ADD COLUMN suggested_tags TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE threads ADD COLUMN dismissed_tags TEXT NOT NULL DEFAULT '[]';
      `);
    },
  },
  {
    // How a node's last turn ended (F134, `features/trees/records/last-turn.ts`), as JSON.
    id: 18,
    name: "thread_last_turn",
    up: (db) => {
      db.exec("ALTER TABLE threads ADD COLUMN last_turn TEXT");
    },
  },
  {
    // A card belongs to a thread or to a Terminal tab (F130).
    // SQLite cannot drop a NOT NULL, so the table is built again.
    id: 19,
    name: "terminal_tab_cards",
    up: (db) => {
      db.exec(`
        CREATE TABLE cards_next (
          id TEXT PRIMARY KEY,
          thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
          tab_id TEXT REFERENCES terminal_tabs(id) ON DELETE CASCADE,
          source_key TEXT NOT NULL UNIQUE,
          card TEXT NOT NULL,
          purpose TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('open', 'answered', 'withdrawn')),
          answer TEXT,
          delivery TEXT,
          answered_at INTEGER,
          answered_from TEXT,
          created_at INTEGER NOT NULL,
          CHECK ((thread_id IS NULL) <> (tab_id IS NULL))
        ) STRICT;
        INSERT INTO cards_next (id, thread_id, source_key, card, purpose, state, answer, delivery,
            answered_at, answered_from, created_at)
          SELECT id, thread_id, source_key, card, purpose, state, answer, delivery,
            answered_at, answered_from, created_at
          FROM cards ORDER BY rowid;
        DROP TABLE cards;
        ALTER TABLE cards_next RENAME TO cards;
        CREATE INDEX cards_thread ON cards (thread_id, state);
        CREATE INDEX cards_tab ON cards (tab_id, state);
      `);
    },
  },
  {
    // The source's row a user's fork was made at (F157, `features/trees/forks/fork-groups.ts`).
    // Null for a fork from before this: its place is found from when it was made.
    id: 20,
    name: "thread_fork_anchor",
    up: (db) => {
      db.exec("ALTER TABLE threads ADD COLUMN fork_anchor TEXT");
    },
  },
  {
    // Messages canopy sent to a node, or put a note before, and the transcript entry each became
    // (F164, `features/trees/messages/sent-messages.ts`). `text` is the message as delivered.
    id: 21,
    name: "node_messages",
    up: (db) => {
      db.exec(`
        CREATE TABLE node_messages (
          thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          text TEXT NOT NULL,
          lead TEXT,
          is_canopy INTEGER NOT NULL,
          entry_key TEXT,
          PRIMARY KEY (thread_id, request_id)
        ) STRICT;
        CREATE INDEX node_messages_entry ON node_messages (thread_id, entry_key);
      `);
    },
  },
  {
    // The kind of the new task a tree started on, so a head's later session is told to file it too
    // (F148, `features/trees/create/task-start-instructions.ts`).
    id: 22,
    name: "thread_new_task_kind",
    up: (db) => {
      db.exec("ALTER TABLE threads ADD COLUMN new_task_kind TEXT");
    },
  },
  {
    // The tree that holds a project's Grow drivers (`features/trees/grow`): one per project.
    id: 23,
    name: "improve_trees",
    up: (db) => {
      db.exec(`
        ALTER TABLE trees ADD COLUMN system TEXT;
        CREATE UNIQUE INDEX trees_system ON trees (project_id, system) WHERE system IS NOT NULL;
      `);
    },
  },
  {
    // The Grow driver that launched the tree (`features/trees/grow/launch-tree.ts`).
    id: 24,
    name: "tree_driver",
    up: (db) => {
      db.exec(`
        ALTER TABLE trees ADD COLUMN driver_id TEXT;
        CREATE INDEX trees_driver ON trees (driver_id) WHERE driver_id IS NOT NULL;
      `);
    },
  },
  {
    // The summary a Grow driver proposed as Feature complete (`features/trees/grow/propose-complete.ts`).
    id: 25,
    name: "thread_pending_completion",
    up: (db) => {
      db.exec("ALTER TABLE threads ADD COLUMN pending_completion TEXT");
    },
  },
  {
    // A node's Split with AI while it runs, or once it failed (`features/trees/forks/split-thread.ts`).
    // `request` is the route's body, `anchor` a transcript row; `error` is null while it runs.
    id: 26,
    name: "splits",
    up: (db) => {
      db.exec(`
        CREATE TABLE splits (
          thread_id TEXT PRIMARY KEY REFERENCES threads (id) ON DELETE CASCADE,
          request TEXT NOT NULL,
          anchor TEXT NOT NULL,
          error TEXT
        ) STRICT;
      `);
    },
  },
  {
    // A node's last report. The nodes that waited for it get it with their brief.
    id: 27,
    name: "thread_report",
    up: (db) => {
      db.exec("ALTER TABLE threads ADD COLUMN report TEXT");
    },
  },
  {
    // The files a node read or edited (`features/trees/reads/read-files.ts`). `commit_sha` is where
    // its folder was then; `is_changed` is 1 when a landing changed the file and the node was not
    // told yet, `landed_by` the node that landed it. A path in no commit stays harmless.
    id: 28,
    name: "read_files",
    up: (db) => {
      db.exec(`
        CREATE TABLE read_files (
          thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
          path TEXT NOT NULL,
          commit_sha TEXT NOT NULL,
          is_changed INTEGER NOT NULL DEFAULT 0,
          landed_by TEXT,
          PRIMARY KEY (thread_id, path)
        ) STRICT;
      `);
    },
  },
  {
    // What each turn of an editing node changed (`features/trees/snapshots/turn-snapshots.ts`). The
    // trees are in the shadow repository under `<dataDir>/snapshots`, kept by the refs.
    // `snapshot_settled`: when the sweep first saw the tree archived, closed or merged.
    id: 29,
    name: "turn_snapshots",
    up: (db) => {
      db.exec(`
        CREATE TABLE turn_snapshots (
          thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
          turn INTEGER NOT NULL,
          turn_id TEXT NOT NULL,
          before_ref TEXT NOT NULL UNIQUE,
          before_tree TEXT NOT NULL,
          before_head TEXT NOT NULL,
          is_partial INTEGER NOT NULL,
          started_at INTEGER NOT NULL,
          after_ref TEXT UNIQUE,
          after_tree TEXT,
          after_head TEXT,
          ended_at INTEGER,
          PRIMARY KEY (thread_id, turn)
        ) STRICT;
        CREATE TABLE snapshot_settled (
          tree_id TEXT PRIMARY KEY REFERENCES trees (id) ON DELETE CASCADE,
          settled_at INTEGER NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    // The comments of a node's Changes view that were not sent yet, as JSON
    // (`features/trees/review/review-drafts.ts`).
    id: 30,
    name: "review_drafts",
    up: (db) => {
      db.exec(`
        CREATE TABLE review_drafts (
          thread_id TEXT PRIMARY KEY REFERENCES threads (id) ON DELETE CASCADE,
          comments TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    // The user's approval of a tree's changes (`features/trees/review/review-approvals.ts`), and
    // what they chose at the Clean up offer after a graft; null while it is open.
    id: 31,
    name: "review_approvals",
    up: (db) => {
      db.exec(`
        CREATE TABLE review_approvals (
          tree_id TEXT PRIMARY KEY REFERENCES trees (id) ON DELETE CASCADE,
          approved_at INTEGER NOT NULL
        ) STRICT;
        ALTER TABLE grafts ADD COLUMN cleanup TEXT;
      `);
    },
  },
  {
    // Where a project's first-time setup stands (`features/project-setup/setup-records.ts`).
    // `steps` is a JSON object of step id to status. A project without a row was never asked.
    id: 32,
    name: "project_setups",
    up: (db) => {
      db.exec(`
        CREATE TABLE project_setups (
          project_id TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
          phase TEXT NOT NULL,
          steps TEXT NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    // What went wrong when a worktree was made ready (`trees/worktrees/prepare-worktree.ts`).
    id: 33,
    name: "worktree_setup_problem",
    up: (db) => {
      db.exec("ALTER TABLE worktrees ADD COLUMN setup_problem TEXT");
    },
  },
  {
    // The setup agent of a project whose setup is open (`features/project-setup/agent/`).
    // `session_id` is null before its first message; `proposals` is a JSON array.
    id: 34,
    name: "setup_agents",
    up: (db) => {
      db.exec(`
        CREATE TABLE setup_agents (
          project_id TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
          harness TEXT NOT NULL,
          session_id TEXT,
          proposals TEXT NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    // The thread a Terminal tab became (`features/trees/create/tabs-to-trees.ts`); null until then.
    // No reference: it stays when that thread is deleted, or the tab would come back.
    id: 35,
    name: "terminal_tab_threads",
    up: (db) => {
      db.exec("ALTER TABLE terminal_tabs ADD COLUMN thread_id TEXT");
    },
  },
  {
    // Where a session changes files (`BuildChoiceSchema` in `trees/records/thread-records.ts`); null
    // until the user chose. A tab worked in the project folder, so its session goes on there.
    id: 36,
    name: "tree_build_choice",
    up: (db) => {
      db.exec(`
        ALTER TABLE trees ADD COLUMN build_choice TEXT;
        UPDATE trees SET build_choice = 'own_worktree'
          WHERE id IN (SELECT id FROM threads WHERE parent_id IS NULL AND mode = 'build');
        UPDATE trees SET build_choice = 'project_folder'
          WHERE build_choice IS NULL
            AND id IN (SELECT thread_id FROM terminal_tabs WHERE thread_id IS NOT NULL);
      `);
    },
  },
  {
    // 1: the user no longer reviews this session's splits (sessions-spec.md, SP-5).
    id: 37,
    name: "tree_splits_unasked",
    up: (db) => {
      db.exec("ALTER TABLE trees ADD COLUMN splits_unasked INTEGER NOT NULL DEFAULT 0");
    },
  },
  {
    // Each Grow chat becomes a session of its own (sessions-spec.md, MG-3). Its tree takes the
    // chat's thread id, so `trees.driver_id` still points at it. A finished chat becomes a closed
    // session. The Improve trees that held the chats go; their heads never had a session.
    id: 38,
    name: "grow_chats_to_sessions",
    up: (db) => {
      db.exec(`
        INSERT INTO trees (id, harness, project_id, repo_path, base_branch, base_sha, title,
            created_at, closed_outcome, closed_at, build_choice)
          SELECT chat.id, improve.harness, improve.project_id, improve.repo_path,
            improve.base_branch, improve.base_sha, chat.title, chat.created_at,
            CASE chat.lifecycle WHEN 'completed' THEN 'done' WHEN 'dropped' THEN 'abandoned' END,
            CASE WHEN chat.lifecycle IN ('completed', 'dropped') THEN chat.last_activity_at END,
            CASE chat.mode WHEN 'build' THEN 'own_worktree' END
          FROM threads AS chat JOIN trees AS improve ON improve.id = chat.parent_id
          WHERE improve.system = 'improve';

        WITH RECURSIVE moved (id, session) AS (
          SELECT chat.id, chat.id
            FROM threads AS chat JOIN trees AS improve ON improve.id = chat.parent_id
            WHERE improve.system = 'improve'
          UNION ALL
          SELECT threads.id, moved.session FROM threads JOIN moved ON threads.parent_id = moved.id
        )
        UPDATE threads SET tree_id = moved.session FROM moved WHERE threads.id = moved.id;

        UPDATE worktrees SET tree_id = threads.tree_id
          FROM threads WHERE threads.id = worktrees.thread_id;

        DELETE FROM thread_deps WHERE thread_id IN (
          SELECT threads.id FROM threads JOIN trees ON trees.id = threads.parent_id
            WHERE trees.system = 'improve');

        UPDATE threads SET parent_id = NULL, kind = 'head', role = 'lead', child_order = 0,
            fork_anchor = NULL, reported_at = NULL,
            pending_completion =
              CASE WHEN lifecycle IN ('completed', 'dropped') THEN NULL ELSE pending_completion END,
            lifecycle = CASE WHEN lifecycle = 'draft' THEN 'draft' ELSE 'active' END
          WHERE parent_id IN (SELECT id FROM trees WHERE system = 'improve');

        DELETE FROM trees WHERE system = 'improve';
      `);
    },
  },
  {
    // Grow is gone (sessions-spec.md, GR-5). Its launch cards stay readable as plain questions; an
    // open one is withdrawn, as nothing can act on its answer. No role is `driver` any more.
    id: 39,
    name: "drop_grow_launches",
    up: (db) => {
      db.exec(`
        UPDATE cards
          SET state = CASE state WHEN 'open' THEN 'withdrawn' ELSE state END,
            purpose = json_object('kind', 'askUser', 'callKey', id,
              'question', 'Launch "' || json_extract(purpose, '$.title') || '"?')
          WHERE json_extract(purpose, '$.kind') = 'launchTree';
        UPDATE threads SET role = 'discuss' WHERE role = 'driver';
      `);
    },
  },
  {
    // Shells (`features/shells/shell-records.ts`). A shell outlives the session it was opened from.
    id: 40,
    name: "shells",
    up: (db) => {
      db.exec(`
        CREATE TABLE shells (
          id TEXT PRIMARY KEY,
          request_id TEXT NOT NULL UNIQUE,
          project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
          thread_id TEXT REFERENCES threads (id) ON DELETE SET NULL,
          title TEXT,
          folder TEXT NOT NULL,
          created_at TEXT NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    // What a sleeping shell left (`features/shells/sleep.ts`). `slept_at` is in ms.
    id: 41,
    name: "shell_screens",
    up: (db) => {
      db.exec(`
        CREATE TABLE shell_screens (
          shell_id TEXT PRIMARY KEY REFERENCES shells (id) ON DELETE CASCADE,
          folder TEXT NOT NULL,
          screen TEXT NOT NULL,
          slept_at INTEGER NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    // When the user last answered the card that says every started session is finished
    // (`features/trees/build-choice/closing-card.ts`). In ms.
    id: 42,
    name: "thread_completion_dismissed",
    up: (db) => {
      db.exec("ALTER TABLE threads ADD COLUMN completion_dismissed_at INTEGER");
    },
  },
  {
    // A build lead below the head now has a worktree of its own (`features/trees/sessions/
    // node-folders.ts`). One that started without could only read, so it is a discuss node: it
    // moves with `start_editing`, or when the user sends it to build.
    id: 43,
    name: "child_leads_that_read",
    up: (db) => {
      db.exec(`
        UPDATE threads SET mode = 'discuss'
        WHERE role = 'lead' AND parent_id IS NOT NULL AND lifecycle <> 'draft'
          AND id NOT IN (SELECT thread_id FROM worktrees WHERE kind = 'edit')
      `);
    },
  },
  {
    // A node's number in its tree: the HEAD is 1. `last_number` counts deleted nodes too, so a
    // number never names a second node.
    id: 44,
    name: "node_numbers",
    up: (db) => {
      db.exec(`
        ALTER TABLE threads ADD COLUMN number INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE trees ADD COLUMN last_number INTEGER NOT NULL DEFAULT 0;
        UPDATE threads SET number = counted.number FROM (
          SELECT id, row_number() OVER (
            PARTITION BY tree_id ORDER BY parent_id IS NOT NULL, created_at, child_order, id
          ) AS number FROM threads
        ) AS counted WHERE counted.id = threads.id;
        UPDATE trees SET last_number =
          (SELECT coalesce(max(number), 0) FROM threads WHERE tree_id = trees.id);
        CREATE UNIQUE INDEX threads_number ON threads (tree_id, number);
      `);
    },
  },
  {
    // 1: the node waits for the other one before it starts. 0: it only builds on it.
    id: 45,
    name: "thread_deps_holds",
    up: (db) => {
      db.exec("ALTER TABLE thread_deps ADD COLUMN holds INTEGER NOT NULL DEFAULT 1");
    },
  },
  {
    // What nodes decided for the rest of their tree (`features/trees/decisions/decision-tools.ts`).
    // The tree is the author's, so a decision follows its author into another tree.
    id: 46,
    name: "decisions",
    up: (db) => {
      db.exec(`
        CREATE TABLE decisions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          decision TEXT NOT NULL,
          reason TEXT NOT NULL,
          replaced_by INTEGER REFERENCES decisions(id) ON DELETE SET NULL,
          created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX decisions_thread ON decisions (thread_id);
        CREATE INDEX decisions_replaced_by ON decisions (replaced_by);
      `);
    },
  },
  {
    // How the node's last report ended, and what it says it did not check (`features/trees/children/
    // report.ts`). A report from before this could only mean done.
    id: 47,
    name: "report_result",
    up: (db) => {
      db.exec(`
        ALTER TABLE threads ADD COLUMN report_result TEXT NOT NULL DEFAULT 'done';
        ALTER TABLE threads ADD COLUMN not_checked TEXT NOT NULL DEFAULT '[]';
      `);
    },
  },
  {
    // How long each node has worked (`features/trees/work-time/work-clock.ts`). Nodes from before
    // this get the length of their recorded turns, less the time a turn stood still for the user. A
    // turn that still runs counts up to now; the work clock goes on from there.
    id: 48,
    name: "node_work",
    up: (db) => {
      db.exec(`
        CREATE TABLE node_work (
          thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
          worked_ms INTEGER NOT NULL
        ) STRICT;
        WITH turns AS (
          SELECT recorded.thread_id, recorded.started_at, coalesce(recorded.ended_at,
              CASE WHEN json_extract(threads.last_turn, '$.state.kind') = 'running'
                AND recorded.turn = (SELECT max(turn) FROM turn_snapshots AS newer
                  WHERE newer.thread_id = recorded.thread_id)
              THEN CAST(unixepoch('subsec') * 1000 AS INTEGER) END) AS ended_at
            FROM turn_snapshots AS recorded JOIN threads ON threads.id = recorded.thread_id
        )
        INSERT INTO node_work (thread_id, worked_ms)
          SELECT turns.thread_id, sum(max(0, turns.ended_at - turns.started_at - coalesce((
            SELECT sum(min(coalesce(cards.answered_at, turns.ended_at), turns.ended_at)
                - max(cards.created_at, turns.started_at))
              FROM cards
              WHERE cards.thread_id = turns.thread_id
                AND cards.created_at < turns.ended_at
                AND coalesce(cards.answered_at, turns.ended_at) > turns.started_at
                AND (json_extract(cards.card, '$.kind') = 'approval'
                  OR (json_extract(cards.card, '$.kind') = 'prompt'
                    AND json_extract(cards.card, '$.origin') = 'harness'))
          ), 0)))
          FROM turns WHERE turns.ended_at IS NOT NULL
          GROUP BY turns.thread_id;
      `);
    },
  },
  {
    // What must be true when the node is done, beside its brief (`features/trees/children/
    // child-args.ts`).
    id: 49,
    name: "done_when",
    up: (db) => {
      db.exec("ALTER TABLE threads ADD COLUMN done_when TEXT NOT NULL DEFAULT '[]'");
    },
  },
  {
    // What the checks before a landing said, and failures a lead merged anyway, with why
    // (`features/trees/landing/check-records.ts`).
    id: 50,
    name: "landing_checks",
    up: (db) => {
      db.exec(`
        CREATE TABLE landing_checks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          result TEXT NOT NULL CHECK (result IN ('passed', 'failed', 'forced')),
          detail TEXT NOT NULL,
          created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX landing_checks_thread ON landing_checks (thread_id, result);
      `);
    },
  },
  {
    // Whether a node was ever reopened after it was done, and ever reported that it is blocked
    // (`features/trees/metrics/tree-counts.ts`). Null for nodes from before this: nobody kept it.
    id: 51,
    name: "node_history",
    up: (db) => {
      db.exec(`
        ALTER TABLE threads ADD COLUMN was_reopened INTEGER;
        ALTER TABLE threads ADD COLUMN was_blocked INTEGER;
      `);
    },
  },
  {
    // Each time canopy moved a node's branch to a child's commit, so that work done during the
    // node's own turn is not shown as the node's (`features/trees/changes/node-changes.ts`).
    id: 52,
    name: "snapshot_landings",
    up: (db) => {
      db.exec(`
        CREATE TABLE snapshot_landings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          from_head TEXT NOT NULL,
          to_head TEXT NOT NULL,
          landed_at INTEGER NOT NULL,
          UNIQUE (thread_id, to_head)
        ) STRICT;
      `);
    },
  },
  {
    // A node's stored place (`after_id`, a node with the same lead) and its ID, such as `3A.4A`.
    // `label_letters` counts deleted nodes too, so an ID never names a second node.
    // A `thread_deps` row still names every link, also the one to the `after` node. `need` is what
    // the node waits for; null for waits from before this. `state` is `open` until the need is
    // handed over; a wait of kind `all` ends with the other node's lifecycle instead.
    id: 53,
    name: "node_places",
    up: (db) => {
      db.exec(`
        ALTER TABLE threads ADD COLUMN after_id TEXT REFERENCES threads(id) ON DELETE SET NULL;
        ALTER TABLE threads ADD COLUMN started_early INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE threads ADD COLUMN label TEXT NOT NULL DEFAULT '';
        ALTER TABLE thread_deps ADD COLUMN kind TEXT NOT NULL DEFAULT 'all'
          CHECK (kind IN ('all', 'one'));
        ALTER TABLE thread_deps ADD COLUMN need TEXT;
        ALTER TABLE thread_deps ADD COLUMN state TEXT NOT NULL DEFAULT 'open';
        CREATE TABLE label_letters (
          tree_id TEXT NOT NULL REFERENCES trees(id) ON DELETE CASCADE,
          prefix TEXT NOT NULL,
          used INTEGER NOT NULL,
          PRIMARY KEY (tree_id, prefix)
        ) STRICT;
      `);
      givePlaces(db);
      db.exec("CREATE UNIQUE INDEX threads_label ON threads (tree_id, label)");
    },
  },
  {
    // The messages that went along with this one in its turn, as JSON (`sent-messages.ts`).
    id: 54,
    name: "node_messages_joined",
    up: (db) => db.exec("ALTER TABLE node_messages ADD COLUMN joined TEXT"),
  },
  {
    // Who must follow a decision, and which nodes were told (`features/trees/decisions/`).
    id: 55,
    name: "decision_tells",
    up: (db) => {
      db.exec(`
        ALTER TABLE decisions ADD COLUMN whole_tree INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE decision_tells (
          decision_id INTEGER NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          PRIMARY KEY (decision_id, thread_id)
        ) STRICT;
        CREATE INDEX decision_tells_thread ON decision_tells (thread_id);
      `);
    },
  },
  {
    // What the other node handed over, for a wait of kind `one` (`children/hand-over.ts`).
    id: 56,
    name: "hand_over_text",
    up: (db) => db.exec("ALTER TABLE thread_deps ADD COLUMN given TEXT"),
  },
];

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
