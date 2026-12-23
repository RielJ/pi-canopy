/** MG-6: every Terminal tab with a session is one tree afterwards, with nothing lost or doubled. */
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTabCards } from "@/features/terminal/tab-cards";
import { createTabRows, type TabRow } from "@/features/terminal/tab-rows";
import { createNodeFixture, type NodeFixture } from "../../sessions/__tests__/node-testing";
import { resolveRepo } from "../resolve-repo";
import { createTabsToTrees } from "../tabs-to-trees";

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
});
afterEach(() => fx.close());

const run = (
  from: Pick<NodeFixture, "nodes" | "registry"> = fx,
  releaseTab: (tabId: string) => Promise<void> = async () => {},
) =>
  createTabsToTrees({
    store: fx.store,
    records: fx.records,
    registry: from.registry,
    harness: "pi",
    sessions: from.nodes.sessions,
    resolveRepo,
    releaseTab,
    log: fx.log,
  })();

const rows = () => createTabRows({ store: fx.store });
const save = (message: string) => fx.fake.saveOutside({ cwd: fx.repo.path, message });

function addTab(id: string, savedId: string | undefined, tab: Partial<TabRow> = {}): void {
  const { closedAt, ...rest } = tab;
  rows().insert({
    id,
    requestId: `req-${id}`,
    projectId: "p1",
    cwd: fx.repo.path,
    sessionFile: savedId === undefined ? undefined : join("/pi/sessions", savedId),
    resumed: false,
    title: `Tab ${id}`,
    model: undefined,
    thinking: undefined,
    createdAt: 100,
    lastActiveAt: 200,
    ...rest,
  });
  if (closedAt !== undefined) rows().update(id, { closedAt });
}

const threadIdOf = (tabId: string) =>
  fx.store.db.prepare("SELECT thread_id FROM terminal_tabs WHERE id = ?").get(tabId)?.["thread_id"];
const migrated = () => fx.records.listTrees().filter((tree) => tree.projectId === "p1");

describe("moving Terminal tabs into trees", () => {
  it("keeps open, closed and resumed tabs, with their messages", async () => {
    addTab("open", save("one"), { model: { provider: "fake", id: "small" }, thinking: "high" });
    addTab("closed", save("two"), { closedAt: 300 });
    addTab("resumed", save("three"), { resumed: true });
    const entriesBefore = [...fx.fake.store.saved.values()].flatMap((each) => each.entries);

    expect(await run()).toEqual({ moved: 3, joined: 0, left: 0 });

    expect(migrated().map((tree) => tree.id)).toEqual(["closed", "open", "resumed"]);
    expect(fx.records.getThread("open")).toMatchObject({
      title: "Tab open",
      mode: "discuss",
      archived: false,
      worktreePath: null,
      messageCount: 2,
      createdAt: 100,
      lastActivityAt: 200,
      runSettings: { model: { provider: "fake", id: "small" }, thinkingLevel: "high" },
    });
    expect(fx.records.getThread("closed")?.archived).toBe(true);
    // The tab never said which model, so the session's own stays.
    expect(fx.records.getThread("resumed")?.runSettings.model?.id).toBe("fake-large");
    const entries = migrated().flatMap(({ id }) => {
      const sessionId = fx.records.getThread(id)?.sessionId ?? null;
      return sessionId === null ? [] : (fx.fake.store.sessions.get(sessionId)?.entries ?? []);
    });
    expect(new Set(entries)).toEqual(new Set(entriesBefore));
    expect(entries).toHaveLength(entriesBefore.length);
    expect(fx.started).not.toHaveBeenCalled();
  });

  it("makes one tree of two tabs on one session, from the open one", async () => {
    const savedId = save("shared");
    addTab("old", savedId, { closedAt: 300, lastActiveAt: 900 });
    addTab("now", savedId, { resumed: true });
    expect(await run()).toEqual({ moved: 1, joined: 1, left: 0 });
    expect(migrated().map((tree) => tree.id)).toEqual(["now"]);
    expect(fx.records.getThread("now")?.archived).toBe(false);
    expect([threadIdOf("old"), threadIdOf("now")]).toEqual(["now", "now"]);
  });

  it("does nothing the second time, also after a restart and a deleted session", async () => {
    addTab("a", save("one"));
    addTab("b", save("two"));
    await run();
    fx.records.deleteThreads({ treeId: "a", ids: ["a"] });
    expect(await run(await fx.restart())).toEqual({ moved: 0, joined: 0, left: 0 });
    expect(migrated().map((tree) => tree.id)).toEqual(["b"]);
  });

  it("leaves a tab whose session or folder is gone for later, and moves the rest", async () => {
    addTab("empty", undefined);
    addTab("lost", "not-there");
    addTab("no-repo", fx.fake.saveOutside({ cwd: "/gone", message: "x" }), { cwd: "/gone" });
    addTab("good", save("one"));
    expect(await run()).toEqual({ moved: 1, joined: 0, left: 2 });
    expect(migrated().map((tree) => tree.id)).toEqual(["good"]);
    expect(rows().get("lost")).toBeDefined();
  });

  it("frees a tab's session before it moves the tab, and leaves one that is not freed", async () => {
    addTab("a", save("one"));
    addTab("held", save("two"));
    const treesAtRelease: string[][] = [];
    const release = async (tabId: string) => {
      treesAtRelease.push(migrated().map((tree) => tree.id));
      if (tabId === "held") throw new Error("the host does not answer");
    };
    expect(await run(fx, release)).toEqual({ moved: 1, joined: 0, left: 1 });
    expect(treesAtRelease).toHaveLength(2);
    expect(treesAtRelease[0]).toEqual([]);
    expect(migrated().map((tree) => tree.id)).toEqual(["a"]);
    expect(await run()).toEqual({ moved: 1, joined: 0, left: 0 });
  });

  it("drops the dialogs of a tab it moved", async () => {
    addTab("a", save("one"));
    createTabCards({ store: fx.store }).open({
      tabId: "a",
      dialog: { sessionKey: "terminal:a", dialogId: "d1", kind: "confirm", title: "Sure?" },
      prompt: { kind: "confirm", title: "Sure?", message: "" },
    });
    const cards = () => fx.store.db.prepare("SELECT id FROM cards").all().length;
    expect(cards()).toBe(1);
    await run();
    expect(cards()).toBe(0);
  });
});
