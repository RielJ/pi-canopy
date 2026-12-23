/** Migration 39 keeps Grow's launch cards readable, and leaves no role `driver` (sessions-spec.md, GR-5). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThreadIdSchema } from "@pi-canopy/shared/keys";
import { afterEach, expect, it } from "vitest";
import { MIGRATIONS, openStore, type Store } from "@/features/store/store";
import { createCardStore } from "@/features/trees/cards/card-store";
import { createThreadRecords } from "@/features/trees/records/thread-records";

const dir = mkdtempSync(join(tmpdir(), "canopy-grow-launches-"));
const path = join(dir, "canopy.sqlite");
let store: Store;
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true });
});

const CHAT = ThreadIdSchema.parse("chat");

const card = (id: string, text: string) =>
  JSON.stringify({
    kind: "prompt",
    key: `card:${id}`,
    id,
    origin: "canopy",
    prompt: { kind: "confirm", title: text, message: "Brief" },
    createdAt: 1,
  });

it("withdraws an open launch card, keeps an answered one, and leaves other cards alone", async () => {
  store = await openStore({ path, migrations: MIGRATIONS.filter(({ id }) => id < 39) });
  store.db.exec(`
    INSERT INTO trees (id, harness, project_id, repo_path, base_branch, base_sha, title, created_at)
      VALUES ('chat', 'pi', 'p1', '/w', 'main', 'abc', 'Chat', 1);
    INSERT INTO threads (id, tree_id, parent_id, kind, title, mode, role, lifecycle, message_count,
        child_order, created_at, last_activity_at) VALUES
      ('chat', 'chat', NULL, 'head', 'Chat', 'discuss', 'lead', 'active', 0, 0, 1, 1),
      ('old', 'chat', 'chat', 'fork', 'Old', 'discuss', 'driver', 'active', 0, 0, 2, 2);
  `);
  const insert = store.db.prepare(`
    INSERT INTO cards (id, thread_id, source_key, card, purpose, state, answer, delivery,
        answered_at, answered_from, created_at)
      VALUES (?, 'chat', ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const launch = JSON.stringify({ kind: "launchTree", title: 'Dark "mode"', brief: "b" });
  const ask = JSON.stringify({ kind: "askUser", callKey: "k", question: "Which?" });
  const answer = JSON.stringify({ kind: "confirm", value: true });
  insert.run("open", "s1", card("open", "Launch?"), launch, "open", null, null, null, null, 1);
  insert.run("yes", "s2", card("yes", "Launch?"), launch, "answered", answer, "now", 5, "chat", 2);
  insert.run("ask", "s3", card("ask", "Which?"), ask, "open", null, null, null, null, 3);
  store.close();

  store = await openStore({ path });
  const records = createThreadRecords({ store });
  const cards = createCardStore({ store, records });
  expect(
    cards.list({ threadId: CHAT }).map(({ card: { id }, purpose, state }) => ({
      id,
      purpose,
      state: state.kind,
    })),
  ).toEqual([
    {
      id: "open",
      purpose: { kind: "askUser", callKey: "open", question: 'Launch "Dark "mode""?' },
      state: "withdrawn",
    },
    {
      id: "yes",
      purpose: { kind: "askUser", callKey: "yes", question: 'Launch "Dark "mode""?' },
      state: "answered",
    },
    { id: "ask", purpose: { kind: "askUser", callKey: "k", question: "Which?" }, state: "open" },
  ]);
  expect(records.getThread(ThreadIdSchema.parse("old"))?.role).toBe("discuss");
});
