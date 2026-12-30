/**
 * Close, Reopen and merge-feature through the real routes: a temp `canopy.sqlite`, a temp git repo
 * and the fake harness. Trees come from `POST /roots`; their worktrees from the lifecycle.
 */
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { MergeFeatureResultSchema } from "@pi-canopy/shared/grow/grow";
import {
  CloseTreeResponseSchema,
  ReopenTreeResponseSchema,
} from "@pi-canopy/shared/tree/tree-requests";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import { RequestIdSchema, type SessionId } from "@/features/harness/port/ids";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { createTreesFeature } from "@/features/trees/feature";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import type { ThreadRecords } from "../../records/thread-records";
import type { TreeLifecycle } from "../lifecycle";

let dir: string;
let repo: TempRepo;
let server: CanopyServer;
let fake: FakeHarness;
let token: string;
let records: ThreadRecords;
let lifecycle: TreeLifecycle;
/** `isThere`: the folder still existed when its shells ended. */
let shellsClosedIn: { path: string; isThere: boolean }[];

async function call(path: string, body: unknown) {
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      origin: TEST_ORIGIN,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as unknown };
}

beforeEach(async () => {
  dir = await tempDir("pi-canopy-lifecycle-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
  fake = new FakeHarness();
  const registry = createHarnessRegistry([{ harness: fake }]);
  await registry.checkHealth("pi");
  shellsClosedIn = [];
  const trees = createTreesFeature({
    registry,
    harness: "pi",
    retryMs: 20,
    shells: {
      isOpenIn: () => false,
      closeFolder: async (path) => void shellsClosedIn.push({ path, isThere: existsSync(path) }),
    },
  });
  server = await bootTestServer({
    dir,
    features: [trees],
  });
  ({ records, lifecycle } = trees.parts());
  ({ token } = await pair(server));
});

afterEach(async () => {
  await server.close();
  await removeDir(dir);
});

let requests = 0;
const nextRequest = () => `req-${++requests}`;

async function createTree(title = "Ship it"): Promise<string> {
  const res = await call("/roots", { requestId: nextRequest(), repoPath: repo.path, title });
  expect(res.status).toBe(200);
  return CreateTreeResponseSchema.parse(res.json).tree.id;
}

/** The head's build worktree, with `files` written into it; `commit` commits them. */
async function featureWorktree(
  treeId: string,
  files: Record<string, string>,
  commit: boolean,
  kind: "build" | "edit" = "build",
): Promise<{ path: string; branch: string }> {
  const made = await lifecycle.worktrees.ensure({ threadId: treeId, kind });
  if (made.kind !== "ready" || made.branch === null) throw new Error("no worktree");
  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(made.path, name, ".."), { recursive: true });
    await writeFile(join(made.path, name), content);
  }
  if (commit) {
    repo.git("-C", made.path, "add", "-A");
    repo.git("-C", made.path, "commit", "--quiet", "--no-gpg-sign", "-m", "feature work");
  }
  return { path: made.path, branch: made.branch };
}

describe("POST /threads/:id/close-tree", () => {
  it("freezes the tree, keeps dirty work as a WIP commit, removes the worktree and keeps the branch", async () => {
    const treeId = await createTree();
    const worktree = await featureWorktree(treeId, { "notes.md": "mine\n" }, false);
    const requestId = nextRequest();

    const res = await call(`/threads/${treeId}/close-tree`, {
      requestId,
      outcome: "done",
      reason: "shipped",
    });
    expect(res.status).toBe(200);
    const closed = CloseTreeResponseSchema.parse(res.json);
    expect(closed).toMatchObject({
      rootId: treeId,
      closed: { rootId: treeId, outcome: "done", reason: "shipped" },
      worktreeFailures: [],
    });
    expect(closed.wipCommits).toHaveLength(1);
    expect(closed.wipCommits[0]).toMatchObject({ threadId: treeId, branch: worktree.branch });

    expect(existsSync(worktree.path)).toBe(false);
    // SH-9: its shells end first, so nothing writes to the folder while it goes.
    expect(shellsClosedIn).toEqual([{ path: worktree.path, isThere: true }]);
    expect(repo.git("show", `${worktree.branch}:notes.md`)).toBe("mine\n");
    expect(repo.git("rev-parse", worktree.branch).trim()).toBe(closed.wipCommits[0]?.sha);
    expect(records.getTree(treeId)?.closed).toMatchObject({ outcome: "done", reason: "shipped" });
    expect(records.getThread(treeId)?.worktreePath).toBeNull();

    // The same request again is the same close, with no second WIP commit.
    const again = await call(`/threads/${treeId}/close-tree`, {
      requestId,
      outcome: "done",
      reason: "shipped",
    });
    expect(CloseTreeResponseSchema.parse(again.json)).toEqual(closed);

    // Another request is refused.
    const other = await call(`/threads/${treeId}/close-tree`, {
      requestId: nextRequest(),
      outcome: "abandoned",
    });
    expect(other.status).toBe(409);
    expect(ApiErrorSchema.parse(other.json).error.code).toBe("conflict");
  });

  it("keeps a scratch folder with a person's files, reports it, and retries on the same request", async () => {
    const treeId = await createTree();
    const scratch = await lifecycle.worktrees.ensure({ threadId: treeId, kind: "scratch" });
    if (scratch.kind !== "ready") throw new Error(scratch.message);
    await writeFile(join(scratch.path, "mine.md"), "keep\n");
    const body = { requestId: nextRequest(), outcome: "done" };

    const first = CloseTreeResponseSchema.parse(
      (await call(`/threads/${treeId}/close-tree`, body)).json,
    );
    expect(first.worktreeFailures).toEqual([
      { threadId: treeId, message: expect.stringContaining("mine.md") },
    ]);
    expect(existsSync(scratch.path)).toBe(true);

    await rm(join(scratch.path, "mine.md"));
    const second = CloseTreeResponseSchema.parse(
      (await call(`/threads/${treeId}/close-tree`, body)).json,
    );
    expect(second.worktreeFailures).toEqual([]);
    expect(existsSync(scratch.path)).toBe(false);
  });

  it("answers 404 for a thread that is not a tree's HEAD", async () => {
    const res = await call("/threads/nope/close-tree", {
      requestId: nextRequest(),
      outcome: "done",
    });
    expect(res.status).toBe(404);
    expect(ApiErrorSchema.parse(res.json).error.code).toBe("not_found");
  });

  describe("while a thread runs", () => {
    async function runningTree(): Promise<{ treeId: string; sessionId: SessionId }> {
      const treeId = await createTree();
      const sessionId = records.getThread(treeId)?.sessionId;
      if (sessionId === null || sessionId === undefined) throw new Error("no session");
      fake.script([
        {
          steps: [{ kind: "text", text: "before" }, { kind: "hold" }, { kind: "text", text: "x" }],
          usage: null,
        },
      ]);
      const events: string[] = [];
      fake.subscribe({ sessionId, listener: (event) => events.push(event.type) });
      await fake.deliver({
        sessionId,
        requestId: RequestIdSchema.parse("go"),
        parts: [{ type: "text", markdown: "go" }],
        whenBusy: "followUp",
      });
      await vi.waitFor(() => expect(events).toContain("textDelta"));
      return { treeId, sessionId };
    }

    it("refuses with tree_busy and the running thread", async () => {
      const { treeId } = await runningTree();
      const res = await call(`/threads/${treeId}/close-tree`, {
        requestId: nextRequest(),
        outcome: "done",
      });
      expect(res.status).toBe(409);
      const { error } = ApiErrorSchema.parse(res.json);
      expect(error.code).toBe("tree_busy");
      expect(error.liveThreads).toEqual([
        { id: treeId, rootId: treeId, title: "Ship it", reason: "running" },
      ]);
      expect(records.getTree(treeId)?.closed).toBeNull();
    });

    it("stops the node and closes when the request says force", async () => {
      const { treeId, sessionId } = await runningTree();
      const res = await call(`/threads/${treeId}/close-tree`, {
        requestId: nextRequest(),
        outcome: "abandoned",
        force: true,
      });
      expect(res.status).toBe(200);
      expect(CloseTreeResponseSchema.parse(res.json).closed.outcome).toBe("abandoned");
      const activity = await fake.activity({ sessionId });
      expect(activity).toEqual({ ok: true, value: { kind: "idle" } });
    });

    it("refuses while a command it left running goes on, and force ends that command", async () => {
      const treeId = await createTree();
      const sessionId = records.getThread(treeId)?.sessionId;
      if (sessionId === null || sessionId === undefined) throw new Error("no session");
      fake.setCommandAges({ sessionId, ages: [1000] });
      const close = (more: object) =>
        call(`/threads/${treeId}/close-tree`, {
          requestId: nextRequest(),
          outcome: "done",
          ...more,
        });
      const refused = await close({});
      expect(refused.status).toBe(409);
      expect(ApiErrorSchema.parse(refused.json).error.liveThreads).toEqual([
        { id: treeId, rootId: treeId, title: "Ship it", reason: "background_run" },
      ]);

      expect((await close({ force: true })).status).toBe(200);
      expect(await fake.commandAges({ sessionId })).toEqual([]);
    });
  });
});

describe("POST /threads/:id/reopen-tree", () => {
  it("reopens a closed tree, and a repeat of the request is answered", async () => {
    const treeId = await createTree();
    const first = await featureWorktree(treeId, {}, false);
    await call(`/threads/${treeId}/close-tree`, { requestId: nextRequest(), outcome: "done" });
    expect(existsSync(first.path)).toBe(false);

    const requestId = nextRequest();
    const res = await call(`/threads/${treeId}/reopen-tree`, { requestId });
    expect(res.status).toBe(200);
    expect(ReopenTreeResponseSchema.parse(res.json)).toEqual({ rootId: treeId });
    expect(records.getTree(treeId)?.closed).toBeNull();

    const again = await call(`/threads/${treeId}/reopen-tree`, { requestId });
    expect(again.status).toBe(200);

    const other = await call(`/threads/${treeId}/reopen-tree`, { requestId: nextRequest() });
    expect(other.status).toBe(409);
    expect(ApiErrorSchema.parse(other.json).error.code).toBe("conflict");

    // CL-6: the node gets its folder back, on the branch it kept.
    const back = await lifecycle.worktrees.ensure({ threadId: treeId, kind: "build" });
    if (back.kind !== "ready") throw new Error(back.message);
    expect(back.created).toBe(true);
    expect(back.path).toBe(first.path);
    expect(back.branch).toBe(first.branch);
    expect(existsSync(back.path)).toBe(true);
  });

  it("refuses a tree that is not closed", async () => {
    const treeId = await createTree();
    const res = await call(`/threads/${treeId}/reopen-tree`, { requestId: nextRequest() });
    expect(res.status).toBe(409);
  });
});

describe("POST /roots/:id/merge-feature", () => {
  it("squashes the feature branch into base, then answers already_merged", async () => {
    const treeId = await createTree("Add notes");
    const worktree = await featureWorktree(treeId, { "src/notes.ts": "export {};\n" }, true);
    const before = repo.git("rev-parse", "main").trim();

    const res = await call(`/roots/${treeId}/merge-feature`, { requestId: nextRequest() });
    expect(res.status).toBe(200);
    const merged = MergeFeatureResultSchema.parse(res.json);
    if (merged.result !== "merged") throw new Error(`got ${merged.result}`);
    expect(repo.git("rev-parse", "main").trim()).toBe(merged.sha);
    expect(repo.git("rev-parse", `${merged.sha}^`).trim()).toBe(before);
    expect(repo.git("log", "-1", "--format=%s", "main").trim()).toBe("Add notes");
    // The project checkout has the file: base moved with `merge --ff-only`.
    expect(existsSync(join(repo.path, "src/notes.ts"))).toBe(true);
    expect(existsSync(worktree.path)).toBe(true);

    const again = await call(`/roots/${treeId}/merge-feature`, { requestId: nextRequest() });
    expect(MergeFeatureResultSchema.parse(again.json)).toEqual({ result: "already_merged" });
    expect(repo.git("rev-parse", "main").trim()).toBe(merged.sha);
  });

  it("merges while the project folder holds shared files whose ignore file is gone", async () => {
    const treeId = await createTree();
    await featureWorktree(treeId, { "a.ts": "a\n" }, true);
    await repo.write(".pi/canopy/shared/ab12/x.sh", "x\n");
    const res = await call(`/roots/${treeId}/merge-feature`, { requestId: nextRequest() });
    expect(MergeFeatureResultSchema.parse(res.json).result).toBe("merged");
    expect(existsSync(join(repo.path, ".pi/canopy/shared/ab12/x.sh"))).toBe(true);
  });

  it("lands what came after a merge, also on lines the merge changed", async () => {
    const treeId = await createTree();
    const worktree = await featureWorktree(treeId, { "README.md": "two\n" }, true);
    const merge = async () =>
      MergeFeatureResultSchema.parse(
        (await call(`/roots/${treeId}/merge-feature`, { requestId: nextRequest() })).json,
      );
    expect((await merge()).result).toBe("merged");

    await writeFile(join(repo.path, "other.md"), "base\n");
    repo.commit("base goes on");
    await writeFile(join(worktree.path, "README.md"), "three\n");
    repo.git("-C", worktree.path, "commit", "--quiet", "--no-gpg-sign", "-am", "more work");

    expect((await merge()).result).toBe("merged");
    expect(repo.git("show", "main:README.md")).toBe("three\n");
    expect(repo.git("show", "main:other.md")).toBe("base\n");
    expect((await merge()).result).toBe("already_merged");
  });

  it("marks a Discuss node's edit worktree landed and lets cleanup remove it", async () => {
    const treeId = await createTree();
    const edit = await featureWorktree(treeId, { "a.ts": "a\n" }, true, "edit");
    records.updateThread({ id: treeId, patch: { lifecycle: "completed" } });
    await lifecycle.cleanup.settle(treeId);
    expect(existsSync(edit.path)).toBe(true);

    const res = await call(`/roots/${treeId}/merge-feature`, { requestId: nextRequest() });
    expect(MergeFeatureResultSchema.parse(res.json).result).toBe("merged");
    await vi.waitFor(() => expect(existsSync(edit.path)).toBe(false));
  });

  it("reports a conflict with its files and changes nothing", async () => {
    const treeId = await createTree();
    await featureWorktree(treeId, { "README.md": "feature\n" }, true);
    await writeFile(join(repo.path, "README.md"), "base\n");
    const baseTip = repo.commit("base edit");

    const res = await call(`/roots/${treeId}/merge-feature`, { requestId: nextRequest() });
    expect(res.status).toBe(200);
    expect(MergeFeatureResultSchema.parse(res.json)).toEqual({
      result: "conflict",
      files: ["README.md"],
    });
    expect(repo.git("rev-parse", "main").trim()).toBe(baseTip);
    expect(repo.git("status", "--porcelain").trim()).toBe("");
  });

  it("refuses a feature worktree with uncommitted work", async () => {
    const treeId = await createTree();
    await featureWorktree(treeId, { "draft.ts": "wip\n" }, false);
    const res = await call(`/roots/${treeId}/merge-feature`, { requestId: nextRequest() });
    expect(res.status).toBe(409);
    const { error } = ApiErrorSchema.parse(res.json);
    expect(error.code).toBe("conflict");
    expect(error.details?.files).toEqual(["draft.ts"]);
  });

  it("refuses a tree with no feature branch and a closed tree", async () => {
    const treeId = await createTree();
    const none = await call(`/roots/${treeId}/merge-feature`, { requestId: nextRequest() });
    expect(none.status).toBe(409);

    await featureWorktree(treeId, { "a.ts": "a\n" }, true);
    await call(`/threads/${treeId}/close-tree`, { requestId: nextRequest(), outcome: "done" });
    const closed = await call(`/roots/${treeId}/merge-feature`, { requestId: nextRequest() });
    expect(closed.status).toBe(409);
    expect(ApiErrorSchema.parse(closed.json).error.message).toContain("closed");

    const missing = await call("/roots/nope/merge-feature", { requestId: nextRequest() });
    expect(missing.status).toBe(404);
  });
});
