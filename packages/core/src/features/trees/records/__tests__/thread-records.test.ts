import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionIdSchema } from "@/features/harness/port/ids";
import { openStore, type Store } from "@/features/store/store";
import {
  createThreadRecords,
  type NewThread,
  type RecordChange,
  type ThreadPatch,
  type ThreadRecords,
} from "../thread-records";

const REPO = { path: "/repo", baseBranch: "main", baseSha: "abc1234def" };

let dir: string;
let store: Store;
let records: ThreadRecords;
let clock: number;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "canopy-records-"));
  store = await openStore({ path: join(dir, "canopy.sqlite") });
  clock = 1_000;
  records = createThreadRecords({ store, now: () => clock });
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

function createRoot(id = "t-root") {
  return records.createTree({
    tree: { harness: "pi", projectId: null, repo: REPO, title: "Root" },
    head: { id, title: "Root", mode: "discuss" },
  });
}

describe("thread records", () => {
  it("creates a tree with its head thread and reads both back", () => {
    const { tree, head } = createRoot();
    expect(tree).toEqual({
      id: "t-root",
      harness: "pi",
      buildChoice: null,
      splitsUnasked: false,
      projectId: null,
      driverId: null,
      repo: REPO,
      title: "Root",
      createdAt: 1_000,
      closed: null,
    });
    expect(head).toMatchObject({
      id: "t-root",
      treeId: "t-root",
      parentId: null,
      kind: "head",
      lifecycle: "active",
      archived: false,
      tags: [],
      runSettings: {},
      sessionId: null,
      dependsOn: [],
      createdAt: 1_000,
      lastActivityAt: 1_000,
    });
    expect(records.getTree("t-root")).toEqual(tree);
    expect(records.getThread("t-root")).toEqual(head);
    expect(records.listTrees()).toEqual([tree]);
  });

  it("numbers the nodes of a tree, and never gives a deleted node's number again", () => {
    const { head } = createRoot();
    const other = createRoot("t-other").head;
    const add = (id: string) =>
      records.createThread({
        id,
        treeId: "t-root",
        parentId: "t-root",
        kind: "fork",
        title: id,
        mode: "discuss",
      }).number;
    expect([head.number, other.number, add("a"), add("b")]).toEqual([1, 1, 2, 3]);
    records.deleteThreads({ treeId: "t-root", ids: ["b"] });
    expect(add("c")).toBe(4);
  });

  it("gives each node an ID from its lead and row, and never gives a deleted node's ID again", () => {
    createRoot();
    const add = (id: string, parentId = "t-root", afterId: string | null = null) =>
      records.createThread({
        id,
        treeId: "t-root",
        parentId,
        kind: "fork",
        title: id,
        mode: "build",
        afterId,
      }).label;
    expect([add("a"), add("b"), add("c", "t-root", "a"), add("in", "c")]).toEqual([
      "1A",
      "1B",
      "2A",
      "2A.3A",
    ]);
    records.deleteThreads({ treeId: "t-root", ids: ["b"] });
    expect(add("d")).toBe("1C");

    // The place can change; the ID stays.
    const moved = records.updateThread({ id: "c", patch: { afterId: "d" } });
    expect(moved).toMatchObject({ label: "2A", afterId: "d", dependsOn: ["d"] });
  });

  it("changes a node's place only on request, and closes the gap a deleted node leaves", () => {
    createRoot();
    const add = (id: string, more: Partial<NewThread> = {}) =>
      records.createThread({
        id,
        treeId: "t-root",
        parentId: "t-root",
        kind: "fork",
        title: id,
        mode: "build",
        lifecycle: "draft",
        ...more,
      });
    add("a");
    add("b", { afterId: "a" });
    add("c", { afterId: "b", dependsOn: ["b"] });
    const patchC = (patch: ThreadPatch) => records.updateThread({ id: "c", patch });
    // b is further down than a. Links once decided the place, so this wait moved d below b.
    add("d", { afterId: "a" });
    expect(records.updateThread({ id: "d", patch: { dependsOn: ["a", "b"] } })).toMatchObject({
      afterId: "a",
      dependsOn: ["a", "b"],
    });

    expect(patchC({ dependsOn: ["b", "a"], needs: { a: "its types" } })).toMatchObject({
      afterId: "b",
      dependsOn: ["b", "a"],
      needs: { a: "its types" },
    });
    // Without the wait it still comes after b.
    expect(patchC({ dependsOn: [] })).toMatchObject({
      afterId: "b",
      startedEarly: true,
      dependsOn: [],
      needs: {},
    });
    expect(patchC({ dependsOn: ["b"] })).toMatchObject({ startedEarly: false, dependsOn: ["b"] });
    records.updateThread({ id: "b", patch: { archived: true } });
    expect(records.getThread("c")?.afterId).toBe("b");

    records.deleteThreads({ treeId: "t-root", ids: ["b"] });
    expect(records.getThread("c")).toMatchObject({ afterId: "a", dependsOn: ["a"] });
    add("inside", { parentId: "a" });
    expect(() => patchC({ afterId: "inside" })).toThrow("different parents");
  });

  it("keeps a wait that was asked for when that node becomes the one it comes after", () => {
    createRoot();
    const add = (id: string, more: Partial<NewThread> = {}) =>
      records.createThread({
        id,
        treeId: "t-root",
        parentId: "t-root",
        kind: "fork",
        title: id,
        mode: "build",
        lifecycle: "draft",
        ...more,
      });
    const waitsForA = { afterId: "a", startedEarly: false, dependsOn: ["a"] };
    add("a", { lifecycle: "active" });
    add("early", { afterId: "a", startedEarly: true });
    add("behind", { afterId: "early", dependsOn: ["early", "a"] });
    add("free", { dependsOn: ["a"] });

    // The place of a node that started early, without its early start.
    expect(
      records.updateThread({ id: "free", patch: { afterId: "a", startedEarly: true } }),
    ).toMatchObject(waitsForA);
    records.deleteThreads({ treeId: "t-root", ids: ["early"] });
    expect(records.getThread("behind")).toMatchObject(waitsForA);
  });

  it("updates thread fields and tree fields", () => {
    createRoot();
    const sessionId = SessionIdSchema.parse("pi-1");
    const thread = records.updateThread({
      id: "t-root",
      patch: {
        title: "Renamed",
        archived: true,
        tags: ["ui"],
        runSettings: { model: { provider: "p", id: "m" } },
        sessionId,
        messageCount: 3,
      },
    });
    expect(thread).toMatchObject({
      title: "Renamed",
      archived: true,
      tags: ["ui"],
      runSettings: { model: { provider: "p", id: "m" } },
      sessionId,
      messageCount: 3,
    });
    expect(records.listThreads()).toEqual([]);
    expect(records.listThreads({ archived: true })).toHaveLength(1);

    const tree = records.updateTree({
      id: "t-root",
      patch: { closed: { outcome: "done", reason: null, at: 5 } },
    });
    expect(tree?.closed).toEqual({ outcome: "done", reason: null, at: 5 });
    expect(records.updateThread({ id: "missing", patch: { title: "x" } })).toBeUndefined();
  });

  it("keeps a thread's dependency list in order", () => {
    createRoot();
    for (const id of ["a", "b"]) {
      records.createThread({
        id,
        treeId: "t-root",
        parentId: "t-root",
        kind: "fork",
        title: id,
        mode: "build",
      });
    }
    const c = records.createThread({
      id: "c",
      treeId: "t-root",
      parentId: "t-root",
      kind: "fork",
      title: "c",
      mode: "build",
      dependsOn: ["b", "a"],
    });
    expect(c.dependsOn).toEqual(["b", "a"]);
    expect(records.updateThread({ id: "c", patch: { dependsOn: ["a"] } })?.dependsOn).toEqual([
      "a",
    ]);
    expect(records.listThreads({ treeId: "t-root" }).map((t) => t.id)).toEqual([
      "a",
      "b",
      "c",
      "t-root",
    ]);
  });

  it("emits a change event for every write, after it commits", () => {
    const changes: RecordChange[] = [];
    const stop = records.onChange((change) => changes.push(change));
    createRoot();
    records.updateThread({ id: "t-root", patch: { title: "x" } });
    records.updateTree({ id: "t-root", patch: { title: "y" } });
    stop();
    records.updateThread({ id: "t-root", patch: { title: "z" } });
    expect(changes).toEqual([
      { kind: "tree", id: "t-root" },
      { kind: "thread", id: "t-root" },
      { kind: "thread", id: "t-root" },
      { kind: "tree", id: "t-root" },
    ]);
  });

  it("refuses to change a tree's harness", () => {
    createRoot();
    expect(() =>
      store.db.prepare("UPDATE trees SET harness = 'other' WHERE id = 't-root'").run(),
    ).toThrow(/harness is immutable/);
    expect(records.getTree("t-root")?.harness).toBe("pi");
  });

  it("keeps its rows across a reopen", async () => {
    createRoot();
    records.updateThread({ id: "t-root", patch: { tags: ["kept"] } });
    store.close();
    store = await openStore({ path: join(dir, "canopy.sqlite") });
    records = createThreadRecords({ store });
    expect(records.getThread("t-root")?.tags).toEqual(["kept"]);
    expect(records.getTree("t-root")?.harness).toBe("pi");
  });
});
