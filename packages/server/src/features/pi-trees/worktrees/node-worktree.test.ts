import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestRepo, type TestRepo } from "@/features/threads/testing";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { childKey, PiChildDocs, type PiChild } from "../children/children";
import { sqliteTreeStore } from "../tree-store-sqlite";
import { type NodeRow, TreeRows } from "../tree-rows";
import { gitKey, PiGitDocs } from "./node-git";
import { prepareNodeFolder } from "./node-worktree";

let dir: string;
let repo: TestRepo;
let store: Store;
let rows: TreeRows;
let trees: ReturnType<typeof sqliteTreeStore>;
let head: NodeRow;
let treeNo: number;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "node-worktree-"));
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
  const created = rows.createTree({
    projectId: "p1",
    engine: "pi",
    title: "Tree",
    root: { role: "feature_head", title: "Head", cwd: repo.path },
  });
  head = created.root;
  treeNo = created.tree.id;
  await trees.transact((tx) =>
    tx.put(PiGitDocs, gitKey(head.id, head.id), { repoPath: repo.path, branch: "canopy/feat-x" }),
  );
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

const addChild = async (
  input: Pick<NodeRow, "role" | "title"> & { parentId?: NodeRow["id"] },
  child: Partial<PiChild> = {},
): Promise<NodeRow> => {
  const parentId = input.parentId ?? head.id;
  const [row] = rows.addNodes(treeNo, [{ parentId, role: input.role, title: input.title }]);
  if (row === undefined) throw new Error("child not added");
  await trees.transact((tx) =>
    tx.put(PiChildDocs, childKey(head.id, row.id), {
      parentId,
      title: input.title,
      brief: "do it",
      dependsOn: [],
      state: "started",
      order: 0,
      ...child,
    }),
  );
  return row;
};

const prepare = (row: NodeRow) =>
  prepareNodeFolder({ row, rows, store: trees, dataDir: join(dir, "data") });

describe("prepareNodeFolder", () => {
  it("gives a build child its own worktree cut from the HEAD's feature branch", async () => {
    const build = await addChild({ role: "feature_build", title: "API" });
    const cwd = await prepare(build);

    expect(cwd).not.toBe(repo.path);
    expect(rows.node(build.id)?.cwd).toBe(cwd);
    const git = await trees.read(PiGitDocs, gitKey(head.id, build.id));
    expect(git).toMatchObject({
      repoPath: repo.path,
      worktree: { path: cwd, base: "canopy/feat-x" },
    });
    const branch = repo.git("-C", cwd, "rev-parse", "--abbrev-ref", "HEAD");
    expect(branch).toBe(git?.branch);
    expect(repo.git("merge-base", "--is-ancestor", "canopy/feat-x", branch)).toBe("");

    // Idempotent: a second open keeps the folder.
    expect(await prepare({ ...build, cwd: undefined })).toBe(cwd);
  });

  it("puts a Discuss child in its parent's folder with no git of its own", async () => {
    const helper = await addChild({ role: "helper", title: "Research" });
    expect(await prepare(helper)).toBe(repo.path);
    expect(await trees.read(PiGitDocs, gitKey(head.id, helper.id))).toBeUndefined();
  });

  it("cuts a build child under a sub-head from the HEAD's branch", async () => {
    const sub = await addChild({ role: "sub_head", title: "Sub" });
    await prepare(sub);
    const build = await addChild({ role: "feature_build", title: "Leaf", parentId: sub.id });
    const cwd = await prepare(build);
    expect(cwd).not.toBe(repo.path);
    expect((await trees.read(PiGitDocs, gitKey(head.id, build.id)))?.worktree?.base).toBe(
      "canopy/feat-x",
    );
  });

  it("merges a done sibling's branch into a dependent build child", async () => {
    const first = await addChild({ role: "feature_build", title: "Schema" });
    const firstCwd = await prepare(first);
    await writeFile(join(firstCwd, "schema.sql"), "create table t;\n");
    repo.git("-C", firstCwd, "add", "-A");
    repo.git("-C", firstCwd, "commit", "--quiet", "--no-gpg-sign", "-m", "schema");
    await trees.transact(async (tx) => {
      const key = childKey(head.id, first.id);
      const value = await tx.read(PiChildDocs, key);
      if (value !== undefined) await tx.put(PiChildDocs, key, { ...value, state: "done" });
    });

    const second = await addChild(
      { role: "feature_build", title: "Queries" },
      { dependsOn: [first.id], order: 1 },
    );
    const secondCwd = await prepare(second);
    expect(await readFile(join(secondCwd, "schema.sql"), "utf8")).toBe("create table t;\n");
  });

  it("puts a build child in its parent's folder when the tree has no git", async () => {
    const created = rows.createTree({
      projectId: "p1",
      engine: "pi",
      title: "No git",
      root: { role: "plain_root", title: "Root", cwd: dir },
    });
    const [build] = rows.addNodes(created.tree.id, [
      { parentId: created.root.id, role: "plain_build", title: "API" },
    ]);
    if (build === undefined) throw new Error("child not added");
    expect(await prepare(build)).toBe(dir);
    expect(rows.node(build.id)?.cwd).toBe(dir);
  });
});
