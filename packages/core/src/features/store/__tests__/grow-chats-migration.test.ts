/** Migration 38 turns Grow chats into sessions and loses nothing (sessions-spec.md, MG-3 and MG-6). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { MIGRATIONS, openStore, type Store } from "@/features/store/store";
import { createThreadRecords } from "@/features/trees/records/thread-records";

const dir = mkdtempSync(join(tmpdir(), "canopy-grow-chats-"));
const path = join(dir, "canopy.sqlite");
let store: Store;
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true });
});

const count = (sql: string): number => Number(store.db.prepare(sql).get()?.["n"]);

/** What must be the same before and after. The Improve head is no chat, so it is not counted. */
const counts = () => ({
  chats: count(
    `SELECT count(*) AS n FROM threads WHERE id NOT IN (SELECT id FROM trees WHERE system = 'improve')`,
  ),
  messages: count("SELECT sum(message_count) AS n FROM threads"),
  links: count(
    "SELECT count(*) AS n FROM trees JOIN threads ON threads.id = trees.driver_id",
  ),
  worktrees: count("SELECT count(*) AS n FROM worktrees"),
});

it("makes each Grow chat a session, with the threads below it", async () => {
  store = await openStore({ path, migrations: MIGRATIONS.filter(({ id }) => id < 38) });
  // Raw SQL: today's stores no longer write this shape.
  store.db.exec(`
    INSERT INTO trees (id, harness, project_id, repo_path, base_branch, base_sha, title, created_at,
        system, driver_id) VALUES
      ('improve', 'pi', 'p1', '/w', 'main', 'abc', 'Grow', 1, 'improve', NULL),
      ('launched', 'pi', 'p1', '/w', 'main', 'abc', 'Launched', 5, NULL, 'open'),
      ('plain', 'pi', 'p1', '/w', 'main', 'abc', 'Plain', 6, NULL, NULL);
    INSERT INTO threads (id, tree_id, parent_id, kind, title, mode, role, lifecycle, message_count,
        child_order, pending_completion, created_at, last_activity_at) VALUES
      ('improve', 'improve', NULL, 'head', 'Grow', 'discuss', 'lead', 'active', 0, 0, NULL, 1, 1),
      ('open', 'improve', 'improve', 'fork', 'Open', 'discuss', 'driver', 'active', 7, 0, 'Ready', 2, 20),
      ('done', 'improve', 'improve', 'fork', 'Done', 'discuss', 'driver', 'completed', 5, 1, 'Old', 3, 30),
      ('dropped', 'improve', 'improve', 'fork', 'Dropped', 'discuss', 'driver', 'dropped', 1, 2, NULL, 4, 40),
      ('below', 'improve', 'open', 'side_quest', 'Below', 'discuss', 'discuss', 'active', 3, 0, NULL, 5, 21),
      ('deeper', 'improve', 'below', 'fork', 'Deeper', 'build', 'build', 'completed', 2, 0, NULL, 6, 22),
      ('launched', 'launched', NULL, 'head', 'Launched', 'build', 'lead', 'active', 9, 0, NULL, 5, 50),
      ('plain', 'plain', NULL, 'head', 'Plain', 'discuss', 'lead', 'active', 4, 0, NULL, 6, 60);
    INSERT INTO worktrees (thread_id, kind, tree_id, path, repo_path, base_sha, created_at, touched_at)
      VALUES ('deeper', 'build', 'improve', '/w/deeper', '/w', 'abc', 6, 6),
        ('launched', 'build', 'launched', '/w/launched', '/w', 'abc', 5, 5);
  `);
  const before = counts();
  store.close();

  store = await openStore({ path });
  expect(counts()).toEqual(before);
  expect(store.db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

  const records = createThreadRecords({ store });
  expect(records.listTrees({ projectId: "p1" }).map(({ id }) => id).toSorted()).toEqual([
    "done",
    "dropped",
    "launched",
    "open",
    "plain",
  ]);
  expect(records.getTree("open")).toMatchObject({
    title: "Open",
    repo: { path: "/w", baseBranch: "main", baseSha: "abc" },
    buildChoice: null,
    closed: null,
  });
  expect(records.getThread("open")).toMatchObject({
    treeId: "open",
    parentId: null,
    kind: "head",
    role: "lead",
    pendingCompletion: "Ready",
  });
  expect(records.getTree("done")?.closed).toMatchObject({ outcome: "done", at: 30 });
  expect(records.getThread("done")).toMatchObject({ lifecycle: "active", pendingCompletion: null });
  expect(records.getTree("dropped")?.closed).toMatchObject({ outcome: "abandoned", at: 40 });

  expect(records.getThread("below")).toMatchObject({ treeId: "open", parentId: "open" });
  expect(records.getThread("deeper")).toMatchObject({ treeId: "open", lifecycle: "completed" });
  expect(
    store.db.prepare("SELECT thread_id, tree_id FROM worktrees ORDER BY thread_id").all(),
  ).toMatchObject([
    { thread_id: "deeper", tree_id: "open" },
    { thread_id: "launched", tree_id: "launched" },
  ]);
  expect(records.listTrees({ driverId: "open" }).map(({ id }) => id)).toEqual(["launched"]);
});
