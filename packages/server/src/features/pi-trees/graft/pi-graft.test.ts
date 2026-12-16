import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLandingLocks } from "@/features/feature-roots/merge/landing";
import { createTestRepo, type TestRepo } from "@/features/threads/testing";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { childKey, type PiChild, PiChildDocs } from "../children/children";
import { sqliteTreeStore } from "../tree-store-sqlite";
import { type NodeRow, TreeRows } from "../tree-rows";
import { gitKey, PiGitDocs } from "../worktrees/node-git";
import { landPiChild } from "../worktrees/node-landing";
import { prepareNodeFolder } from "../worktrees/node-worktree";
import { createPiGraft, featureKey, PiFeatureDocs, piFeatureProgress } from "./pi-graft";

let dir: string;
let repo: TestRepo;
let store: Store;
let rows: TreeRows;
let trees: ReturnType<typeof sqliteTreeStore>;
let head: NodeRow;
let treeNo: number;
let needing: Set<string>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-graft-"));
  repo = await createTestRepo(join(dir, "repo"));
  repo.git("branch", "canopy/feat-x");
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
  trees = sqliteTreeStore({ store, rows, now: () => 1 });
  needing = new Set();
  const created = rows.createTree({
    projectId: "p1",
    engine: "pi",
    title: "Add the API",
    root: { role: "feature_head", title: "Head", cwd: repo.path },
  });
  head = created.root;
  treeNo = created.tree.id;
  await trees.transact((tx) =>
    tx.put(PiGitDocs, gitKey(head.id, head.id), {
      repoPath: repo.path,
      branch: "canopy/feat-x",
      mergeInto: "main",
    }),
  );
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

const graft = () =>
  createPiGraft({
    rows,
    store: trees,
    needsYou: (id) => needing.has(id),
    dataDir: join(dir, "data"),
  });

async function child(state: PiChild["state"]): Promise<{ row: NodeRow; cwd: string }> {
  const [row] = rows.addNodes(treeNo, [{ parentId: head.id, role: "feature_build", title: "API" }]);
  if (row === undefined) throw new Error("child not added");
  await trees.transact((tx) =>
    tx.put(PiChildDocs, childKey(head.id, row.id), {
      parentId: head.id,
      title: "API",
      brief: "b",
      dependsOn: [],
      state,
      order: 0,
    }),
  );
  const cwd = await prepareNodeFolder({ row, rows, store: trees, dataDir: join(dir, "data") });
  return { row, cwd };
}

async function landedChild(): Promise<{ row: NodeRow; cwd: string }> {
  const made = await child("done");
  await writeFile(join(made.cwd, "api.txt"), "api\n");
  const landed = await landPiChild({
    store: trees,
    nodeId: made.row.id,
    locks: createLandingLocks(),
  });
  expect(landed).toMatchObject({ kind: "landed" });
  return made;
}

describe("pi Merge into base", () => {
  it("squashes the feature branch into base as one commit named after the tree", async () => {
    await landedChild();
    const before = repo.git("rev-parse", "main");

    const result = await graft().mergeFeature(head.id);

    expect(result).toMatchObject({ result: "merged" });
    expect(repo.git("rev-parse", "main^")).toBe(before);
    expect(repo.git("log", "-1", "--format=%s", "main")).toBe("Add the API");
    expect(repo.git("show", "main:api.txt")).toBe("api");
    expect(await trees.read(PiFeatureDocs, featureKey(head.id))).toMatchObject({
      mergeState: "merged",
      cleanup: "offered",
    });
    expect(await graft().mergeFeature(head.id)).toEqual({ result: "already_merged" });
  });

  it("waits until every child is done and none needs you", async () => {
    const { row } = await child("started");
    expect(await graft().mergeFeature(head.id)).toEqual({
      kind: "refused",
      message: "0 of 1 node completed.",
    });
    needing.add(row.id);
    expect(await graft().mergeFeature(head.id)).toEqual({
      kind: "refused",
      message: "1 node needs you.",
    });
  });

  it("refuses a node that is not a pi HEAD, and a tree with no base", async () => {
    const { row } = await child("done");
    expect(await graft().mergeFeature(row.id)).toMatchObject({ kind: "not_found" });
    expect(graft().owns(row.id)).toBe(false);
    expect(graft().owns(head.id)).toBe(true);
    await trees.transact((tx) =>
      tx.put(PiGitDocs, gitKey(head.id, head.id), {
        repoPath: repo.path,
        branch: "canopy/feat-x",
      }),
    );
    expect(await graft().mergeFeature(head.id)).toMatchObject({ kind: "refused" });
  });
});

describe("pi Clean up", () => {
  it("removes the children's worktrees and deletes the squashed branches", async () => {
    const { row, cwd } = await landedChild();
    const childBranch = (await trees.read(PiGitDocs, gitKey(head.id, row.id)))?.branch;
    expect(await graft().cleanupFeature(head.id)).toMatchObject({ kind: "refused" });
    await graft().mergeFeature(head.id);

    const result = await graft().cleanupFeature(head.id);

    expect(result).toMatchObject({ cleanup: "done", unmergedBranches: [] });
    if (!("cleanup" in result)) throw new Error("not cleaned");
    expect(result.deletedBranches.toSorted()).toEqual(["canopy/feat-x", childBranch].toSorted());
    expect(existsSync(cwd)).toBe(false);
    expect(await trees.read(PiFeatureDocs, featureKey(head.id))).toMatchObject({
      cleanup: "done",
    });
  });

  it("Keep only hides the offer", async () => {
    expect(await graft().cleanupFeature(head.id, { keep: true })).toMatchObject({
      cleanup: "kept",
    });
    expect(await trees.read(PiFeatureDocs, featureKey(head.id))).toEqual({
      mergeState: "none",
      cleanup: "kept",
    });
  });
});

describe("piFeatureProgress", () => {
  it("counts done and needs-you over the children that were not dropped", () => {
    const doc = (state: PiChild["state"]): PiChild => ({
      parentId: "h",
      title: "x",
      brief: "x",
      dependsOn: [],
      state,
      order: 0,
    });
    expect(
      piFeatureProgress(
        [
          { key: "a", value: doc("done") },
          { key: "b", value: doc("started") },
          { key: "c", value: doc("dropped") },
        ],
        (id) => id === "b",
      ),
    ).toEqual({ done: 1, total: 2, needsYou: 1, dropped: 1 });
  });
});
