/** Migration 44: every node has a number in its tree, counted from its HEAD. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { MIGRATIONS, openStore, type Store } from "@/features/store/store";

const dir = mkdtempSync(join(tmpdir(), "canopy-node-numbers-"));
const path = join(dir, "canopy.sqlite");
let store: Store;
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true });
});

it("numbers the nodes of each tree in the order they were made, the HEAD first", async () => {
  store = await openStore({ path, migrations: MIGRATIONS.filter(({ id }) => id < 44) });
  store.db.exec(`
    INSERT INTO trees (id, harness, project_id, repo_path, base_branch, base_sha, title, created_at)
      VALUES ('one', 'pi', 'p1', '/w', 'main', 'abc', 'One', 1),
             ('two', 'pi', 'p1', '/w', 'main', 'abc', 'Two', 1);
    INSERT INTO threads (id, tree_id, parent_id, kind, title, mode, role, lifecycle, child_order,
        created_at, last_activity_at) VALUES
      ('one', 'one', NULL, 'head', 'One', 'build', 'lead', 'active', 0, 5, 5),
      ('b', 'one', 'one', 'fork', 'B', 'build', 'build', 'active', 2, 5, 5),
      ('a', 'one', 'one', 'fork', 'A', 'build', 'build', 'completed', 1, 5, 5),
      ('c', 'one', 'a', 'fork', 'C', 'build', 'build', 'draft', 3, 9, 9),
      ('two', 'two', NULL, 'head', 'Two', 'build', 'lead', 'active', 0, 1, 1);
  `);
  store.close();

  store = await openStore({ path });
  const rows = store.db.prepare("SELECT id, number FROM threads ORDER BY tree_id, number").all();
  expect(rows.map(({ id, number }) => `${String(id)} ${String(number)}`)).toEqual([
    "one 1",
    "a 2",
    "b 3",
    "c 4",
    "two 1",
  ]);
  const next = store.db.prepare("SELECT id, last_number FROM trees ORDER BY id").all();
  expect(next.map((tree) => tree["last_number"])).toEqual([4, 1]);
});
