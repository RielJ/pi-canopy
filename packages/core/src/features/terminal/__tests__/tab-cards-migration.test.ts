/** Migration 19 rebuilds `cards`: a node's cards stay, and a card has a thread or a tab. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { MIGRATIONS, openStore, type Store } from "@/features/store/store";
import { createCardStore } from "@/features/trees/cards/card-store";
import { createThreadRecords } from "@/features/trees/records/thread-records";
import { createTabCards } from "../tab-cards";
import { createTabRows } from "../tab-rows";

const dir = mkdtempSync(join(tmpdir(), "canopy-tab-cards-"));
const path = join(dir, "canopy.sqlite");
let store: Store;
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true });
});

it("keeps a node's cards, and ties each card to one owner", async () => {
  store = await openStore({ path, migrations: MIGRATIONS.filter(({ id }) => id < 19) });
  const { tree } = createThreadRecords({ store }).createTree({
    tree: {
      harness: "pi",
      projectId: null,
      repo: { path: "/w", baseBranch: "main", baseSha: "a" },
      title: "T",
      createdAt: 1,
    },
    head: {
      id: "11111111-1111-4111-8111-111111111111",
      title: "T",
      mode: "discuss",
      lifecycle: "active",
      worktreePath: null,
      sessionId: null,
      createdAt: 1,
    },
  });
  const nodeCard = createCardStore({ store, records: createThreadRecords({ store }) }).open({
    threadId: tree.id,
    sourceKey: "node",
    content: { kind: "prompt", origin: "harness", prompt: { kind: "input", title: "Node?" } },
    purpose: { kind: "askUser", callKey: "k", question: "Node?" },
  });
  if (nodeCard === undefined) throw new Error("no card");
  store.close();

  store = await openStore({ path });
  const nodes = createCardStore({ store, records: createThreadRecords({ store }) });
  expect(nodes.get(nodeCard)).toMatchObject({ threadId: tree.id, state: { kind: "open" } });

  const rows = createTabRows({ store });
  rows.insert({
    id: "tab1",
    requestId: "r1",
    projectId: "p1",
    cwd: "/w",
    sessionFile: undefined,
    resumed: false,
    title: "Tab",
    model: undefined,
    thinking: undefined,
    createdAt: 1,
    lastActiveAt: 1,
  });
  const tabs = createTabCards({ store });
  const prompt = { kind: "input", title: "Tab?" } as const;
  const dialog = { sessionKey: "terminal:tab1", dialogId: "d1", kind: "input", title: "Tab?" };
  tabs.open({ tabId: "tab1", dialog: { ...dialog, kind: "input" }, prompt });
  const [tabCard] = tabs.listOpen("p1");
  expect(tabCard?.card).toMatchObject({ prompt });
  // Neither store sees the other's cards.
  expect(nodes.get(tabCard?.card.id ?? "")).toBeUndefined();
  expect(tabs.get(nodeCard)).toBeUndefined();

  const own = (threadId: string | null, tabId: string | null) => () =>
    store.db
      .prepare(
        `INSERT INTO cards (id, thread_id, tab_id, source_key, card, purpose, state, created_at)
         VALUES ('x', ?, ?, 'x', '{}', '{}', 'open', 1)`,
      )
      .run(threadId, tabId);
  expect(own(null, null)).toThrow(/CHECK/);
  expect(own(tree.id, "tab1")).toThrow(/CHECK/);
  expect(own(null, "no-tab")).toThrow(/FOREIGN KEY/);

  rows.remove("tab1");
  expect(tabs.listOpen("p1")).toEqual([]);
  expect(nodes.list({ threadId: tree.id })).toHaveLength(1);
});
