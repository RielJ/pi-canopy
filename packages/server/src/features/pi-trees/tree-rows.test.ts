import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { EngineSwitch } from "./engine-switch";
import { isPiThreadId, newPiNodeId } from "./ids";
import { TreeRows } from "./tree-rows";

let store: Store;
let legacyMax: number;
let rows: TreeRows;
let changes: string[];

beforeEach(async () => {
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  legacyMax = 0;
  rows = new TreeRows(store, { legacyMaxTreeId: () => legacyMax, now: () => 7 });
  changes = [];
  store.subscribe((batch) => changes.push(batch.map((c) => `${c.table}:${c.op}`).join(",")));
});

afterEach(() => store.close());

const root = { role: "plain_root", title: "Root" } as const;
const tree = (projectId = "p1") =>
  rows.createTree({ projectId, engine: "pi", title: "Tree", root });

describe("pi node ids", () => {
  it("are pt_ ids that never look like a Durable thread id", () => {
    const id = newPiNodeId();
    expect(id).toMatch(/^pt_/);
    expect(isPiThreadId(id)).toBe(true);
    expect(isPiThreadId("17387")).toBe(false);
    expect(isPiThreadId("pt_short")).toBe(false);
  });
});

describe("TreeRows", () => {
  it("numbers a new tree above the largest legacy id, then above its own trees", () => {
    legacyMax = 17_387;
    expect(tree().tree.id).toBe(17_388);
    expect(tree().tree.id).toBe(17_389);
    // Durable minted more ids meanwhile: the next pi tree goes above them too.
    legacyMax = 17_500;
    expect(tree().tree.id).toBe(17_501);
    // A lower legacy maximum never lowers the next id.
    legacyMax = 3;
    expect(tree().tree.id).toBe(17_502);
  });

  it("creates the tree with its root as node 1 and tells listeners after the commit", () => {
    const { tree: created, root: head } = tree();
    expect(created).toMatchObject({ projectId: "p1", engine: "pi", archived: false, createdAt: 7 });
    expect(head).toMatchObject({ treeId: created.id, nodeNo: 1, parentId: undefined });
    expect(rows.nodes(created.id)).toEqual([head]);
    expect(changes).toEqual(["trees:insert,nodes:insert"]);
  });

  it("numbers a batch of nodes 2..N in order, and the next batch after it", () => {
    const { tree: created, root: head } = tree();
    const batch = rows.addNodes(created.id, [
      { parentId: head.id, role: "helper", title: "a" },
      { parentId: head.id, role: "helper", title: "b" },
    ]);
    expect(batch.map((n) => n.nodeNo)).toEqual([2, 3]);
    const next = rows.addNodes(created.id, [
      { parentId: batch[0]!.id, role: "helper", title: "c" },
    ]);
    expect(next[0]).toMatchObject({ nodeNo: 4, parentId: batch[0]!.id });
    expect(rows.nodes(created.id).map((n) => [n.nodeNo, n.title])).toEqual([
      [1, "Root"],
      [2, "a"],
      [3, "b"],
      [4, "c"],
    ]);
  });

  it("rolls back the whole batch when one node's parent is in another tree", () => {
    const first = tree();
    const second = tree();
    expect(() =>
      rows.addNodes(first.tree.id, [
        { parentId: first.root.id, role: "helper", title: "ok" },
        { parentId: second.root.id, role: "helper", title: "bad" },
      ]),
    ).toThrow(/parent_other_tree/);
    expect(rows.nodes(first.tree.id)).toHaveLength(1);
    // The failed batch left no gap.
    expect(
      rows.addNodes(first.tree.id, [{ parentId: first.root.id, role: "helper", title: "x" }])[0]
        ?.nodeNo,
    ).toBe(2);
  });

  it("refuses to renumber a node or move it to another tree", () => {
    const { tree: created, root: head } = tree();
    const [child] = rows.addNodes(created.id, [{ parentId: head.id, role: "helper", title: "a" }]);
    expect(() =>
      store.db.prepare("UPDATE nodes SET node_no = 9 WHERE id = ?").run(child!.id),
    ).toThrow(/node_fixed/);
    expect(() =>
      store.db.prepare("UPDATE nodes SET tree_id = ? WHERE id = ?").run(tree().tree.id, child!.id),
    ).toThrow(/node_fixed/);
    // Other columns still update.
    store.db.prepare("UPDATE nodes SET status = 'running' WHERE id = ?").run(child!.id);
    expect(rows.node(child!.id)?.status).toBe("running");
  });

  it("refuses a second root and a child without a parent", () => {
    const { tree: created } = tree();
    expect(() =>
      store.db
        .prepare(
          `INSERT INTO nodes (id, tree_id, node_no, role, title, created_at)
           VALUES (?, ?, 2, 'helper', 'orphan', 0)`,
        )
        .run(newPiNodeId(), created.id),
    ).toThrow(/CHECK/);
  });
});

describe("EngineSwitch", () => {
  let engines: EngineSwitch;
  beforeEach(() => {
    engines = new EngineSwitch(store, rows, () => 9);
  });

  it("starts new trees on pi until the project switches", () => {
    expect(engines.forNewTrees("p1")).toBe("pi");
    engines.setForNewTrees("p1", "durable");
    expect(engines.forNewTrees("p1")).toBe("durable");
    expect(engines.forNewTrees("p2")).toBe("pi");
    engines.setForNewTrees("p1", "pi");
    expect(engines.forNewTrees("p1")).toBe("pi");
    // A server composed for Durable tests starts unset projects there.
    expect(new EngineSwitch(store, rows, () => 9, "durable").forNewTrees("p2")).toBe("durable");
  });

  it("keeps a tree's engine after the project switches, and refuses to change it", () => {
    const { tree: created, root: head } = tree();
    engines.setForNewTrees("p1", "durable");
    expect(engines.ofThread(head.id)).toBe("pi");
    expect(() =>
      store.db.prepare("UPDATE trees SET engine = 'durable' WHERE id = ?").run(created.id),
    ).toThrow(/engine_fixed/);
    // Renaming the tree is still allowed.
    store.db.prepare("UPDATE trees SET title = 'Renamed' WHERE id = ?").run(created.id);
    expect(rows.tree(created.id)?.title).toBe("Renamed");
  });

  it("names Durable for a decimal id and nothing for an unknown pt_ id", () => {
    expect(engines.ofThread("17387")).toBe("durable");
    expect(engines.ofThread(newPiNodeId())).toBeUndefined();
  });
});
