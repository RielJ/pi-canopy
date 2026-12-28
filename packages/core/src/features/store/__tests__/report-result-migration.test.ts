/** Migration 47: a report from before `result` existed reads as done. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { MIGRATIONS, openStore, type Store } from "@/features/store/store";
import { createThreadRecords } from "@/features/trees/records/thread-records";

const dir = mkdtempSync(join(tmpdir(), "canopy-report-result-"));
const path = join(dir, "canopy.sqlite");
let store: Store;
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true });
});

it("reads the reports of existing nodes as done", async () => {
  store = await openStore({ path, migrations: MIGRATIONS.filter(({ id }) => id < 47) });
  store.db.exec(`
    INSERT INTO trees (id, harness, project_id, repo_path, base_branch, base_sha, title, created_at)
      VALUES ('one', 'pi', 'p1', '/w', 'main', 'abc', 'One', 1);
    INSERT INTO threads (id, tree_id, number, parent_id, kind, title, mode, role, lifecycle,
        child_order, reported_at, report, created_at, last_activity_at) VALUES
      ('one', 'one', 1, NULL, 'head', 'One', 'build', 'lead', 'active', 0, NULL, NULL, 5, 5),
      ('a', 'one', 2, 'one', 'fork', 'A', 'build', 'build', 'completed', 1, 7, 'Did A.', 5, 5),
      ('b', 'one', 3, 'one', 'fork', 'B', 'build', 'build', 'active', 2, 8, 'Did B.', 5, 5);
  `);
  store.close();

  store = await openStore({ path });
  const records = createThreadRecords({ store });
  for (const [id, report] of [
    ["a", "Did A."],
    ["b", "Did B."],
  ] as const) {
    expect(records.getThread(id)).toMatchObject({ report, reportResult: "done", notChecked: [] });
  }
});
