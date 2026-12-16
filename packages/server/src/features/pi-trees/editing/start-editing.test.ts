import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memoryNodeEngine } from "@/features/engine/ports/testing/memory-ports";
import type { CanopyToolResult } from "@/features/engine/tools/canopy-tool";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { createTestRepo, type TestRepo } from "@/features/threads/testing";
import { childKey, PiChildDocs } from "../children/children";
import { readNodePrompt } from "../context/node-prompt";
import { sessionSource } from "../nodes/node-runtime";
import { piNodeTooling } from "../tools/node-tooling";
import { createPiToolList } from "../tools/tool-list";
import { sqliteTreeStore } from "../tree-store-sqlite";
import { type NodeRow, TreeRows } from "../tree-rows";
import { gitKey, PiGitDocs } from "../worktrees/node-git";
import { createStartEditingTool, moveIfPending, START_EDITING_TOOL_NAME } from "./start-editing";

let dir: string;
let repo: TestRepo;
let store: Store;
let rows: TreeRows;
let trees: ReturnType<typeof sqliteTreeStore>;
let head: NodeRow;
let treeNo: number;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "start-editing-"));
  repo = await createTestRepo(join(dir, "repo"));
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
    root: { role: "plain_root", title: "Head", cwd: repo.path },
  });
  head = created.root;
  treeNo = created.tree.id;
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

async function addHelper(): Promise<NodeRow> {
  const [row] = rows.addNodes(treeNo, [{ parentId: head.id, role: "helper", title: "Look" }]);
  if (row === undefined) throw new Error("child not added");
  await trees.transact((tx) =>
    tx.put(PiChildDocs, childKey(head.id, row.id), {
      parentId: head.id,
      title: "Look",
      brief: "look and fix",
      dependsOn: [],
      state: "started",
      order: 0,
    }),
  );
  // A Discuss child reads in its parent's folder and has run once.
  rows.setCwd(row.id, repo.path);
  rows.setSession(row.id, { sessionFile: join(dir, "s", "helper.jsonl"), hostId: "h1" });
  return row;
}

const tool = () => createStartEditingTool({ rows, dataDir: join(dir, "data") });
let callNo = 0;
const call = (nodeId: string): Promise<CanopyToolResult> =>
  tool().run(
    {},
    { nodeId, toolCallId: `c${++callNo}`, now: () => 1 },
    { store: trees, engine: memoryNodeEngine() },
  );
const text = (result: CanopyToolResult) =>
  result.content.map((part) => (part.type === "text" ? part.text : "")).join("");

async function move(nodeId: string, closed: string[] = []) {
  return moveIfPending({
    nodeId,
    rows,
    docs: trees,
    store,
    close: async (id) => {
      closed.push(id);
    },
    now: () => 5,
  });
}

const pendingNotes = (nodeId: string) =>
  store.db
    .prepare("SELECT request_id, payload FROM outbox WHERE node_id = ? AND state = 'pending'")
    .all(nodeId);

describe("start_editing", () => {
  it("cuts a worktree off the parent's branch and leaves the node where it is until its turn ends", async () => {
    repo.git("checkout", "-q", "-b", "canopy/base");
    await trees.transact((tx) =>
      tx.put(PiGitDocs, gitKey(head.id, head.id), { repoPath: repo.path, branch: "canopy/base" }),
    );
    const helper = await addHelper();

    const result = await call(helper.id);

    expect(result.isError).toBe(false);
    expect(text(result)).toContain("End your turn now");
    const git = await trees.read(PiGitDocs, gitKey(head.id, helper.id));
    expect(git?.worktree?.base).toBe("canopy/base");
    expect(repo.git("-C", git?.worktree?.path ?? "", "rev-parse", "--abbrev-ref", "HEAD")).toBe(
      git?.branch,
    );
    // Still in its parent's folder, so it still only reads.
    expect(rows.node(helper.id)?.cwd).toBe(repo.path);
    // A second call finds the same worktree.
    expect(text(await call(helper.id))).toContain(git?.worktree?.path);
  });

  it("refuses when no git is tracked above the node", async () => {
    const helper = await addHelper();
    const result = await call(helper.id);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("not in a git repository");
    expect(await trees.read(PiGitDocs, gitKey(head.id, helper.id))).toBeUndefined();
  });

  it("refuses a node that writes already", async () => {
    const result = await call(head.id);
    expect(result.isError).toBe(true);
  });

  it("is offered to Discuss children only", () => {
    const list = createPiToolList({ tasks: () => [], startEditing: tool() });
    const names = (role: NodeRow["role"]) => list.canopyTools(role).map(({ name }) => name);
    expect(names("helper")).toContain(START_EDITING_TOOL_NAME);
    expect(names("plain_discuss")).toContain(START_EDITING_TOOL_NAME);
    expect(names("sub_head")).toContain(START_EDITING_TOOL_NAME);
    expect(names("feature_build")).not.toContain(START_EDITING_TOOL_NAME);
    expect(names("plain_root")).not.toContain(START_EDITING_TOOL_NAME);
  });
});

describe("moveIfPending", () => {
  it("does nothing for a node with no pending move", async () => {
    const helper = await addHelper();
    const closed: string[] = [];
    expect(await move(helper.id, closed)).toBe(false);
    expect(closed).toEqual([]);
    expect(pendingNotes(helper.id)).toEqual([]);
  });

  it("closes the session, forks it into the worktree on the next open, and queues the note", async () => {
    await trees.transact((tx) =>
      tx.put(PiGitDocs, gitKey(head.id, head.id), { repoPath: repo.path, branch: "main" }),
    );
    const helper = await addHelper();
    await call(helper.id);
    const path = (await trees.read(PiGitDocs, gitKey(head.id, helper.id)))?.worktree?.path;
    const closed: string[] = [];

    expect(await move(helper.id, closed)).toBe(true);

    expect(closed).toEqual([helper.id]);
    const moved = rows.node(helper.id);
    expect(moved?.cwd).toBe(path);
    expect(moved?.sessionFile).toBeUndefined();
    // The next open copies the old session into the worktree under the same pi session id.
    expect(sessionSource(moved ?? helper, join(dir, "sessions"))).toEqual({
      sessionDir: join(dir, "sessions", helper.id),
      forkFrom: join(dir, "s", "helper.jsonl"),
      reuseSessionId: true,
    });
    const notes = pendingNotes(helper.id);
    expect(notes).toHaveLength(1);
    expect(JSON.stringify(notes)).toContain("You are now in your own worktree");
    // Moved: a second idle settles as usual.
    expect(await move(helper.id)).toBe(false);
  });

  it("lets the node write once its folder is its own worktree", async () => {
    await trees.transact((tx) =>
      tx.put(PiGitDocs, gitKey(head.id, head.id), { repoPath: repo.path, branch: "main" }),
    );
    const helper = await addHelper();
    const tooling = piNodeTooling({
      list: createPiToolList({ tasks: () => [] }),
      docs: trees,
      router: () => {
        throw new Error("no calls here");
      },
      now: () => 1,
    });
    const writes = async () => (await tooling.policy(rows.node(helper.id) ?? helper))?.writes;

    expect(await writes()).toBe(false);
    await call(helper.id);
    expect(await writes()).toBe(false);
    await move(helper.id);
    expect(await writes()).toBe(true);
  });

  it("names the worktree in the node's prompt only once it moved", async () => {
    await trees.transact((tx) =>
      tx.put(PiGitDocs, gitKey(head.id, head.id), { repoPath: repo.path, branch: "main" }),
    );
    const helper = await addHelper();
    const before = await readNodePrompt(trees, { nodeId: helper.id, cwd: repo.path });
    expect(before).toContain("call start_editing first");

    await call(helper.id);
    expect(await readNodePrompt(trees, { nodeId: helper.id, cwd: repo.path })).toBe(before);

    await move(helper.id);
    const cwd = rows.node(helper.id)?.cwd;
    const after = await readNodePrompt(trees, { nodeId: helper.id, cwd });
    expect(after).toContain(`Workspace: the worktree ${cwd}`);
    expect(after).toContain("editing in a worktree of your own");
  });
});
