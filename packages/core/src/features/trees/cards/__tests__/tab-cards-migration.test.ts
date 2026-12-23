/** Migration 19 rebuilds `cards`: a node's cards stay, and a card has a thread or a tab. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { MIGRATIONS, openStore, type Store } from "@/features/store/store";
import { createCardStore } from "@/features/trees/cards/card-store";
import { createThreadRecords } from "@/features/trees/records/thread-records";
import { insertOldTab, insertOldTabCard } from "../../create/__tests__/old-tabs";

const dir = mkdtempSync(join(tmpdir(), "canopy-tab-cards-"));
const path = join(dir, "canopy.sqlite");
let store: Store;
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true });
});

it("keeps a node's cards, and ties each card to one owner", async () => {
  store = await openStore({ path, migrations: MIGRATIONS.filter(({ id }) => id < 19) });
  // Raw SQL: today's stores write columns that later migrations add.
  const treeId = "11111111-1111-4111-8111-111111111111";
  const nodeCard = "card1";
  store.db.exec(`
    INSERT INTO trees (id, harness, repo_path, base_branch, base_sha, title, created_at)
      VALUES ('${treeId}', 'pi', '/w', 'main', 'a', 'T', 1);
    INSERT INTO threads (id, tree_id, kind, title, mode, lifecycle, created_at, last_activity_at)
      VALUES ('${treeId}', '${treeId}', 'head', 'T', 'discuss', 'active', 1, 1);
  `);
  store.db
    .prepare(
      `INSERT INTO cards (id, thread_id, source_key, card, purpose, state, created_at)
       VALUES (?, ?, 'node', ?, ?, 'open', 1)`,
    )
    .run(
      nodeCard,
      treeId,
      JSON.stringify({
        id: nodeCard,
        key: `card:${nodeCard}`,
        kind: "prompt",
        origin: "harness",
        createdAt: 1,
        prompt: { kind: "input", title: "Node?" },
      }),
      JSON.stringify({ kind: "askUser", callKey: "k", question: "Node?" }),
    );
  store.close();

  store = await openStore({ path });
  const nodes = createCardStore({ store, records: createThreadRecords({ store }) });
  expect(nodes.get(nodeCard)).toMatchObject({ threadId: treeId, state: { kind: "open" } });

  insertOldTab(store, { id: "tab1", projectId: "p1", cwd: "/w", savedId: undefined });
  insertOldTabCard(store, "tab1");
  expect(nodes.get("card-tab1")).toBeUndefined();

  const own = (threadId: string | null, tabId: string | null) => () =>
    store.db
      .prepare(
        `INSERT INTO cards (id, thread_id, tab_id, source_key, card, purpose, state, created_at)
         VALUES ('x', ?, ?, 'x', '{}', '{}', 'open', 1)`,
      )
      .run(threadId, tabId);
  expect(own(null, null)).toThrow(/CHECK/);
  expect(own(treeId, "tab1")).toThrow(/CHECK/);
  expect(own(null, "no-tab")).toThrow(/FOREIGN KEY/);

  store.db.exec("DELETE FROM terminal_tabs");
  expect(store.db.prepare("SELECT id FROM cards WHERE tab_id IS NOT NULL").all()).toEqual([]);
  expect(nodes.list({ threadId: treeId })).toHaveLength(1);
});
