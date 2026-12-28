/** Migration 48: what a node worked before is the length of its turns, less what the user held. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { MIGRATIONS, openStore, type Store } from "@/features/store/store";

const dir = mkdtempSync(join(tmpdir(), "canopy-node-work-"));
const path = join(dir, "canopy.sqlite");
let store: Store;
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true });
});

it("adds up the ended turns without the time an approval held one", async () => {
  store = await openStore({ path, migrations: MIGRATIONS.filter(({ id }) => id < 48) });
  store.db.exec(`
    INSERT INTO trees (id, harness, project_id, repo_path, base_branch, base_sha, title, created_at)
      VALUES ('one', 'pi', 'p1', '/w', 'main', 'abc', 'One', 1);
    INSERT INTO threads (id, tree_id, number, parent_id, kind, title, mode, role, lifecycle,
        child_order, created_at, last_activity_at) VALUES
      ('one', 'one', 1, NULL, 'head', 'One', 'build', 'lead', 'active', 0, 5, 5),
      ('new', 'one', 2, 'one', 'fork', 'New', 'build', 'build', 'draft', 1, 5, 5),
      ('busy', 'one', 3, 'one', 'fork', 'Busy', 'build', 'build', 'active', 2, 5, 5);
    UPDATE threads SET last_turn = '{"by":"node","state":{"kind":"running"}}' WHERE id = 'busy';
    INSERT INTO turn_snapshots (thread_id, turn, turn_id, before_ref, before_tree, before_head,
        is_partial, started_at, ended_at) VALUES
      ('one', 1, 't1', 'r1', 'x', 'x', 0, 1000, 2000),
      ('one', 2, 't2', 'r2', 'x', 'x', 0, 5000, 9000),
      ('one', 3, 't3', 'r3', 'x', 'x', 0, 10000, NULL),
      ('busy', 1, 't4', 'r4', 'x', 'x', 0, ${Date.now() - 60_000}, NULL);
    INSERT INTO cards (id, thread_id, source_key, card, purpose, state, answered_at, created_at)
      VALUES
      ('held', 'one', 'k1', '{"kind":"approval"}', '{}', 'answered', 8000, 6000),
      ('asked', 'one', 'k2', '{"kind":"prompt","origin":"canopy"}', '{}', 'answered', 8500, 8000);
  `);
  store.close();

  store = await openStore({ path });
  const rows = store.db.prepare("SELECT thread_id, worked_ms FROM node_work").all();
  const worked = new Map(rows.map((row) => [row["thread_id"], Number(row["worked_ms"])]));
  expect([...worked.keys()].toSorted()).toEqual(["busy", "one"]);
  // 1000 of the first turn, and 4000 less the 2000 the approval took of the second. The third
  // never got an end, and does not run.
  expect(worked.get("one")).toBe(3000);
  // Its turn still runs.
  expect(Math.round((worked.get("busy") ?? 0) / 1000)).toBeCloseTo(60, -1);
});
