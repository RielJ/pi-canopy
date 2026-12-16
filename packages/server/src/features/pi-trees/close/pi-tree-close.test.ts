import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestRepo, type TestRepo } from "@/features/threads/testing";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { buildPiGraph } from "../views/pi-projection";
import { sqliteTreeStore } from "../tree-store-sqlite";
import { type NodeRow, TreeRows } from "../tree-rows";
import { gitKey, PiGitDocs } from "../worktrees/node-git";
import { prepareNodeFolder } from "../worktrees/node-worktree";
import { closedKey, closedView, createPiTreeClose, PiClosedDocs } from "./pi-tree-close";

let dir: string;
let repo: TestRepo;
let store: Store;
let rows: TreeRows;
let trees: ReturnType<typeof sqliteTreeStore>;
let head: NodeRow;
let treeNo: number;
const abort = vi.fn<(nodeId: string) => Promise<void>>();
const closeSession = vi.fn<(nodeId: string) => Promise<void>>();

beforeEach(async () => {
  abort.mockReset().mockResolvedValue();
  closeSession.mockReset().mockResolvedValue();
  dir = await mkdtemp(join(tmpdir(), "pi-tree-close-"));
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

const service = (liveChildren?: (nodeId: string) => number) =>
  createPiTreeClose({
    rows,
    store: trees,
    engine: { abort },
    closeSession,
    log: pino({ level: "silent" }),
    now: () => 50,
    ...(liveChildren === undefined ? {} : { liveChildren }),
  });

async function buildChild(): Promise<{ row: NodeRow; cwd: string }> {
  const [row] = rows.addNodes(treeNo, [{ parentId: head.id, role: "feature_build", title: "API" }]);
  if (row === undefined) throw new Error("child not added");
  const cwd = await prepareNodeFolder({ row, rows, store: trees, dataDir: join(dir, "data") });
  return { row, cwd };
}

describe("pi tree Close", () => {
  it("freezes the tree, stops every node and shelves build worktrees as WIP commits", async () => {
    const { row: build, cwd } = await buildChild();
    await writeFile(join(cwd, "draft.txt"), "half done\n");

    const result = await service().close({
      threadId: head.id,
      requestId: "r1",
      outcome: "abandoned",
      reason: "not needed",
    });

    expect(result).toMatchObject({
      kind: "closed",
      rootId: head.id,
      closed: { rootId: head.id, outcome: "abandoned", reason: "not needed", at: 50 },
      worktreeFailures: [],
    });
    if (result.kind !== "closed") throw new Error("not closed");
    expect(result.wipCommits).toHaveLength(1);
    const [wip] = result.wipCommits;
    const git = await trees.read(PiGitDocs, gitKey(head.id, build.id));
    expect(wip).toMatchObject({ threadId: build.id, branch: git?.branch });
    expect(repo.git("show", `${wip?.sha}:draft.txt`)).toBe("half done");
    expect(existsSync(cwd)).toBe(false);

    expect(abort.mock.calls.map(([id]) => id)).toEqual([head.id, build.id]);
    expect(closeSession.mock.calls.map(([id]) => id)).toEqual([head.id, build.id]);
    expect(rows.tree(treeNo)?.archived).toBe(true);
    const doc = await trees.read(PiClosedDocs, closedKey(head.id));
    const graph = buildPiGraph(
      rows,
      () => [],
      undefined,
      (rootId) => (doc === undefined ? undefined : closedView(rootId, doc)),
    );
    expect(graph.nodes.get(build.id)?.closed).toEqual(result.closed);
  });

  it("answers the same request again and refuses another one", async () => {
    const close = service();
    const first = await close.close({ threadId: head.id, requestId: "r1", outcome: "done" });
    const again = await close.close({ threadId: head.id, requestId: "r1", outcome: "done" });
    expect(again).toEqual(first);
    expect(await close.close({ threadId: head.id, requestId: "r2", outcome: "done" })).toEqual({
      kind: "conflict",
      message: "This tree is already closed.",
    });
  });

  it("refuses while a node has background runs going, and closes when forced", async () => {
    const { row: build } = await buildChild();
    const close = service((nodeId) => (nodeId === build.id ? 2 : 0));

    const refused = await close.close({ threadId: head.id, requestId: "r1", outcome: "done" });

    expect(refused).toMatchObject({
      kind: "busy",
      liveThreads: [{ id: build.id, rootId: head.id, title: "API", reason: "background_run" }],
    });
    expect(abort).not.toHaveBeenCalled();
    expect(rows.tree(treeNo)?.archived).toBe(false);

    const forced = await close.close({
      threadId: head.id,
      requestId: "r2",
      outcome: "done",
      force: true,
    });
    expect(forced.kind).toBe("closed");
    expect(closeSession.mock.calls.map(([id]) => id)).toEqual([head.id, build.id]);
  });

  it("refuses a node that is not a tree's HEAD", async () => {
    const { row } = await buildChild();
    expect(
      await service().close({ threadId: row.id, requestId: "r1", outcome: "done" }),
    ).toMatchObject({ kind: "not_found" });
    expect(service().owns(row.id)).toBe(false);
    expect(service().owns(head.id)).toBe(true);
  });
});

describe("pi tree Reopen", () => {
  it("unarchives the tree, and the build worktree comes back on its kept branch", async () => {
    const { row: build, cwd } = await buildChild();
    await writeFile(join(cwd, "draft.txt"), "half done\n");
    const close = service();
    await close.close({ threadId: head.id, requestId: "r1", outcome: "done" });

    expect(await close.reopen({ threadId: head.id, requestId: "o1" })).toEqual({
      kind: "reopened",
      rootId: head.id,
    });
    expect(rows.tree(treeNo)?.archived).toBe(false);
    expect(await trees.read(PiClosedDocs, closedKey(head.id))).toBeUndefined();

    const row = rows.node(build.id);
    if (row === undefined) throw new Error("node gone");
    expect(await prepareNodeFolder({ row, rows, store: trees, dataDir: join(dir, "data") })).toBe(
      cwd,
    );
    expect(await readFile(join(cwd, "draft.txt"), "utf8")).toBe("half done\n");

    // The same Reopen again is answered; another one is refused.
    expect(await close.reopen({ threadId: head.id, requestId: "o1" })).toMatchObject({
      kind: "reopened",
    });
    expect(await close.reopen({ threadId: head.id, requestId: "o2" })).toMatchObject({
      kind: "conflict",
    });
  });
});

describe("closedView", () => {
  it("keeps what the banner shows", () => {
    expect(
      closedView("pt_1", {
        requestId: "r",
        outcome: "done",
        reason: null,
        at: 3,
        wipCommits: [],
        worktreeFailures: [],
      }),
    ).toEqual({ rootId: "pt_1", outcome: "done", reason: null, at: 3 });
  });
});
