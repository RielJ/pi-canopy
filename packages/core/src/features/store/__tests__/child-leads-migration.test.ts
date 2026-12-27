/** Migration 43: a started lead below the head that has no worktree only reads, so it is discuss. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { MIGRATIONS, openStore, type Store } from "@/features/store/store";

const dir = mkdtempSync(join(tmpdir(), "canopy-child-leads-"));
const path = join(dir, "canopy.sqlite");
let store: Store;
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true });
});

it("makes only the started leads without a worktree discuss nodes", async () => {
  store = await openStore({ path, migrations: MIGRATIONS.filter(({ id }) => id < 43) });
  store.db.exec(`
    INSERT INTO trees (id, harness, project_id, repo_path, base_branch, base_sha, title, created_at)
      VALUES ('head', 'pi', 'p1', '/w', 'main', 'abc', 'Head', 1);
    INSERT INTO threads (id, tree_id, parent_id, kind, title, mode, role, lifecycle, created_at,
        last_activity_at) VALUES
      ('head', 'head', NULL, 'head', 'Head', 'build', 'lead', 'active', 1, 1),
      ('reads', 'head', 'head', 'fork', 'Reads', 'build', 'lead', 'active', 2, 2),
      ('done', 'head', 'head', 'fork', 'Done', 'build', 'lead', 'completed', 3, 3),
      ('waits', 'head', 'head', 'fork', 'Waits', 'build', 'lead', 'draft', 4, 4),
      ('writes', 'head', 'head', 'fork', 'Writes', 'build', 'lead', 'active', 5, 5),
      ('builds', 'head', 'head', 'fork', 'Builds', 'build', 'build', 'active', 6, 6);
    INSERT INTO worktrees (thread_id, kind, tree_id, path, repo_path, base_sha, created_at, touched_at)
      VALUES ('writes', 'edit', 'head', '/w/writes', '/w', 'abc', 5, 5);
  `);
  store.close();

  store = await openStore({ path });
  const modes = store.db.prepare("SELECT id, mode FROM threads ORDER BY created_at").all();
  expect(modes.map(({ id, mode }) => `${String(id)}: ${String(mode)}`)).toEqual([
    "head: build",
    "reads: discuss",
    "done: discuss",
    "waits: build",
    "writes: build",
    "builds: build",
  ]);
});
