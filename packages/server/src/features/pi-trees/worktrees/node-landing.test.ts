import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLandingLocks } from "@/features/feature-roots/merge/landing";
import type { StepFailure } from "@/features/feature-roots/merge/feature-git";
import { createTestRepo, type TestRepo } from "@/features/threads/testing";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { sqliteTreeStore } from "../tree-store-sqlite";
import { type NodeRow, TreeRows } from "../tree-rows";
import { gitKey, PiGitDocs } from "./node-git";
import { landAndNotify, landPiChild } from "./node-landing";
import { prepareNodeFolder } from "./node-worktree";

let dir: string;
let repo: TestRepo;
let store: Store;
let rows: TreeRows;
let trees: ReturnType<typeof sqliteTreeStore>;
let head: NodeRow;
let treeNo: number;
const locks = createLandingLocks();

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "node-landing-"));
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

async function child(role: NodeRow["role"], title: string): Promise<{ row: NodeRow; cwd: string }> {
  const [row] = rows.addNodes(treeNo, [{ parentId: head.id, role, title }]);
  if (row === undefined) throw new Error("child not added");
  const cwd = await prepareNodeFolder({ row, rows, store: trees, dataDir: join(dir, "data") });
  return { row, cwd };
}

const tip = (branch: string) => repo.git("rev-parse", branch);
const show = (rev: string) => repo.git("show", rev);

/** Commits `file` on the feature branch in a scratch worktree, as another child's landing would. */
async function commitOnFeature(file: string, text: string): Promise<void> {
  const scratch = join(dir, "scratch");
  repo.git("worktree", "add", scratch, "canopy/feat-x");
  await writeFile(join(scratch, file), text);
  repo.git("-C", scratch, "add", file);
  repo.git("-C", scratch, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", file);
  repo.git("worktree", "remove", scratch);
}

describe("landPiChild", () => {
  it("commits a build child's leftovers and moves the parent branch to its commit", async () => {
    const { row, cwd } = await child("feature_build", "API");
    await writeFile(join(cwd, "api.txt"), "api\n");

    const result = await landPiChild({ store: trees, nodeId: row.id, locks });

    expect(result).toMatchObject({ kind: "landed" });
    if (result.kind !== "landed") throw new Error("not landed");
    expect(tip("canopy/feat-x")).toBe(result.sha);
    expect(show("canopy/feat-x:api.txt")).toBe("api");
    expect(repo.git("log", "-1", "--format=%s", "canopy/feat-x")).toBe("canopy: API");
  });

  it("merges a tip that moved since the child started before it lands", async () => {
    const { row, cwd } = await child("feature_build", "API");
    await writeFile(join(cwd, "api.txt"), "api\n");
    await commitOnFeature("other.txt", "other\n");

    expect(await landPiChild({ store: trees, nodeId: row.id, locks })).toMatchObject({
      kind: "landed",
    });
    expect(show("canopy/feat-x:api.txt")).toBe("api");
    expect(show("canopy/feat-x:other.txt")).toBe("other");
  });

  it("skips a Discuss child, which has no worktree", async () => {
    const { row } = await child("helper", "Research");
    expect(await landPiChild({ store: trees, nodeId: row.id, locks })).toEqual({
      kind: "skipped",
    });
  });
});

describe("landAndNotify", () => {
  it("lets a child settle when its parent's branch is checked out dirty, and tells the parent", async () => {
    const { row, cwd } = await child("feature_build", "API");
    await writeFile(join(cwd, "api.txt"), "api\n");
    const holder = join(dir, "holder");
    repo.git("worktree", "add", holder, "canopy/feat-x");
    await writeFile(join(holder, "wip.txt"), "wip\n");
    const before = tip("canopy/feat-x");

    const answer = await landAndNotify({
      store: trees,
      nodeId: row.id,
      locks,
      parentCwd: holder,
      now: () => 7,
      onFailure: () => undefined,
    });

    expect(answer).toBe("go");
    expect(tip("canopy/feat-x")).toBe(before);
    const notes = store.db.prepare("SELECT node_id AS nodeId, payload FROM outbox").all();
    expect(notes).toEqual([
      { nodeId: head.id, payload: expect.stringContaining("then run `git merge pi-canopy/") },
    ]);
  });

  it("holds a conflicting child and queues a note naming the files", async () => {
    const { row, cwd } = await child("feature_build", "API");
    await writeFile(join(cwd, "same.txt"), "mine\n");
    await commitOnFeature("same.txt", "theirs\n");
    const before = tip("canopy/feat-x");
    const failures: StepFailure[] = [];

    const answer = await landAndNotify({
      store: trees,
      nodeId: row.id,
      locks,
      now: () => 7,
      onFailure: (failure) => failures.push(failure),
    });

    expect(answer).toBe("hold");
    expect(failures).toEqual([]);
    expect(tip("canopy/feat-x")).toBe(before);
    const notes = store.db
      .prepare("SELECT node_id AS nodeId, request_id AS requestId, payload AS text FROM outbox")
      .all();
    expect(notes).toEqual([
      {
        nodeId: row.id,
        requestId: `land-conflict:${row.id}:7`,
        text: expect.stringContaining("conflicts in: same.txt"),
      },
    ]);
  });
});
