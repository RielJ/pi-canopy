/** Migration 53: every node keeps the place it was drawn at, and gets an ID. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseNodeRef } from "@pi-canopy/shared/places/node-label";
import { rowsOf } from "@pi-canopy/shared/places/rows";
import { afterEach, expect, it } from "vitest";
import { MIGRATIONS, openStore, type Store } from "@/features/store/store";
import { byThreadId, pausedBy } from "@/features/trees/children/paused";
import { createThreadRecords } from "@/features/trees/records/thread-records";

const dir = mkdtempSync(join(tmpdir(), "canopy-node-places-"));
const path = join(dir, "canopy.sqlite");
let store: Store;
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true });
});

it("keeps each node where it was drawn, and gives it an ID", async () => {
  store = await openStore({ path, migrations: MIGRATIONS.filter(({ id }) => id < 53) });
  store.db.exec(`
    INSERT INTO trees (id, harness, project_id, repo_path, base_branch, base_sha, title, created_at,
        last_number)
      VALUES ('one', 'pi', 'p1', '/w', 'main', 'abc', 'One', 1, 15),
             ('two', 'pi', 'p1', '/w', 'main', 'abc', 'Two', 1, 5);
    INSERT INTO threads (id, tree_id, number, parent_id, kind, title, mode, role, lifecycle,
        created_at, last_activity_at) VALUES
      ('one', 'one', 1, NULL, 'head', 'One', 'build', 'lead', 'active', 1, 1),
      ('a', 'one', 2, 'one', 'fork', 'A', 'build', 'build', 'completed', 2, 2),
      ('b', 'one', 3, 'one', 'fork', 'B', 'build', 'lead', 'active', 3, 3),
      ('c', 'one', 4, 'one', 'fork', 'C', 'build', 'build', 'draft', 4, 4),
      ('d', 'one', 5, 'one', 'fork', 'D', 'build', 'build', 'active', 5, 5),
      ('b1', 'one', 6, 'b', 'fork', 'B1', 'build', 'build', 'completed', 6, 6),
      ('b2', 'one', 14, 'b', 'fork', 'B2', 'build', 'build', 'active', 7, 7),
      ('f', 'one', 15, 'one', 'fork', 'F', 'build', 'build', 'draft', 8, 8),
      ('two', 'two', 1, NULL, 'head', 'Two', 'build', 'lead', 'active', 1, 1),
      ('gone', 'two', 2, 'two', 'fork', 'Gone', 'build', 'build', 'dropped', 2, 2),
      ('done', 'two', 3, 'two', 'fork', 'Done', 'build', 'build', 'completed', 3, 3),
      ('waits', 'two', 4, 'two', 'fork', 'Waits', 'build', 'build', 'draft', 4, 4),
      ('builds', 'two', 5, 'two', 'fork', 'Builds', 'build', 'build', 'draft', 5, 5);
    -- f continues d and b, both open: it is drawn below d, and nothing holds it.
    -- b waits on a. c waits on a and on b, which is deeper. d builds on b, still open. b2
    -- continues b1, which is done.
    INSERT INTO thread_deps (thread_id, depends_on, position, holds) VALUES
      ('b', 'a', 0, 1), ('c', 'b', 0, 1), ('c', 'a', 1, 1), ('d', 'b', 0, 0), ('b2', 'b1', 0, 0),
      ('f', 'd', 0, 0), ('f', 'b', 1, 0),
      ('waits', 'done', 0, 1), ('waits', 'gone', 1, 1),
      ('builds', 'done', 0, 1), ('builds', 'gone', 1, 0);
  `);
  store.close();

  store = await openStore({ path });
  const records = createThreadRecords({ store });
  const nodes = records.listThreads({ treeId: "one" });
  const rows = rowsOf(nodes.map((node) => ({ ...node, waitsFor: node.dependsOn })));
  expect(
    nodes.map((n) => [n.id, n.label, n.afterId ?? n.parentId, rows.get(n.id), n.startedEarly]),
  ).toEqual([
    ["one", "HEAD", null, 0, false],
    ["a", "1A", "one", 1, false],
    ["b", "2A", "a", 2, false],
    ["c", "3A", "b", 3, false],
    ["d", "3B", "b", 3, true],
    ["b1", "2A.3A", "b", 3, false],
    ["b2", "2A.4A", "b1", 4, false],
    ["f", "4A", "d", 4, true],
  ]);
  expect(records.getThread("two")?.label).toBe("HEAD");
  expect(records.getThread("c")?.dependsOn).toEqual(["b", "a"]);
  expect(records.getThread("f")?.dependsOn).toEqual([]);
  // A dropped node held nothing up, so it pauses no draft now.
  const two = byThreadId(records.listThreads({ treeId: "two", archived: true }));
  for (const id of ["waits", "builds"]) {
    const draft = two.get(id);
    expect(draft).toBeDefined();
    expect(draft === undefined ? undefined : pausedBy(draft, two)).toEqual([]);
  }

  const ref = parseNodeRef("#14");
  expect(nodes.find((n) => ref?.kind === "number" && n.number === ref.number)?.id).toBe("b2");

  // New nodes go on from the letters that the migration used.
  const added = records.createThread({
    id: "e",
    treeId: "one",
    parentId: "one",
    kind: "fork",
    title: "E",
    mode: "build",
    afterId: "b",
  });
  expect(added).toMatchObject({ label: "3C", afterId: "b", number: 16 });
});
