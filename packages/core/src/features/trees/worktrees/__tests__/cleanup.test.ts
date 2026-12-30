/** CL-1 to CL-7 on a temp git repo, a real `canopy.sqlite` and the fake harness. */
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestIdSchema, type SessionId } from "@/features/harness/port/ids";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { createWorktreeCleanup, type WorktreeCleanup } from "../cleanup";
import { removeWorktree } from "../worktree-git";
import type { WorktreeKind } from "../worktree-records";
import { createWorktreeFixture, type WorktreeFixture } from "./worktree-testing";

let fx: WorktreeFixture;
let fake: FakeHarness;
let cleanup: WorktreeCleanup | undefined;

beforeEach(async () => {
  fx = await createWorktreeFixture();
  fake = new FakeHarness();
});
afterEach(async () => {
  cleanup?.stop();
  cleanup = undefined;
  await fx.close();
});

const openShells = new Set<string>();

function makeCleanup(retryMs?: number): WorktreeCleanup {
  cleanup?.stop();
  cleanup = createWorktreeCleanup({
    records: fx.records,
    worktrees: fx.worktreeRecords,
    registry: createHarnessRegistry([{ harness: fake }]),
    shells: { isOpenIn: (path) => openShells.has(path) },
    log: pino({ level: "silent" }),
    now: () => fx.clock.now,
    ...(retryMs === undefined ? {} : { retryMs }),
  });
  return cleanup;
}

/** A folder for the head, as `ensure` makes it. */
async function folder(kind: WorktreeKind, threadId = fx.headId): Promise<string> {
  const made = await fx.worktrees.ensure({ threadId, kind });
  if (made.kind !== "ready") throw new Error(made.message);
  return made.path;
}

const settle = (lifecycle: "completed" | "dropped" = "completed", threadId = fx.headId) =>
  fx.records.updateThread({ id: threadId, patch: { lifecycle } });

describe("CL-1: a Discuss node's scratch worktree", () => {
  it.each(["completed", "dropped"] as const)("is removed when the node is %s", async (state) => {
    const path = await folder("scratch");
    const cl = makeCleanup();
    expect(await cl.settle(fx.headId)).toEqual([
      { threadId: fx.headId, kind: "scratch", outcome: "skipped" },
    ]);
    expect(existsSync(path)).toBe(true);

    settle(state);
    expect(await cl.settle(fx.headId)).toEqual([
      { threadId: fx.headId, kind: "scratch", outcome: "removed" },
    ]);
    expect(existsSync(path)).toBe(false);
    expect(fx.worktreeRecords.get({ threadId: fx.headId, kind: "scratch" })?.removedAt).toBe(
      fx.clock.now,
    );
    expect(fx.records.getThread(fx.headId)?.worktreePath).toBeNull();
    // The folder is gone from git's list too.
    expect(fx.repo.git("worktree", "list", "--porcelain")).not.toContain(path);
  });

  it("waits while a shell is open in it, then goes (SH-9)", async () => {
    const path = await folder("scratch");
    openShells.add(path);
    const cl = makeCleanup(20);
    settle();
    expect(await cl.settle(fx.headId)).toEqual([
      {
        threadId: fx.headId,
        kind: "scratch",
        outcome: "waiting",
        reason: "a shell is open in it",
      },
    ]);
    expect(existsSync(path)).toBe(true);
    openShells.delete(path);
    await vi.waitFor(() => expect(existsSync(path)).toBe(false));
  });

  it("is removed when the node is archived", async () => {
    const path = await folder("scratch");
    const cl = makeCleanup();
    fx.records.updateThread({ id: fx.headId, patch: { archived: true } });
    await cl.settle(fx.headId);
    expect(existsSync(path)).toBe(false);
  });

  it("is removed on its own when the thread record changes", async () => {
    const path = await folder("scratch");
    makeCleanup().start();
    settle("completed");
    await vi.waitFor(() => expect(existsSync(path)).toBe(false));
  });
});

describe("CL-2: a Discuss node's edit worktree", () => {
  it("stays while its commits have not landed, then goes once they have", async () => {
    const path = await folder("edit");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(path, "a.ts"), "export {};\n");
    fx.repo.git("-C", path, "add", "-A");
    fx.repo.git("-C", path, "commit", "--quiet", "--no-gpg-sign", "-m", "edit");
    const cl = makeCleanup();
    settle();
    expect(await cl.settle(fx.headId)).toEqual([
      {
        threadId: fx.headId,
        kind: "edit",
        outcome: "skipped",
        reason: "its commits have not landed",
      },
    ]);
    expect(existsSync(path)).toBe(true);

    fx.worktrees.markLanded(fx.headId);
    expect((await cl.settle(fx.headId)).map((outcome) => outcome.outcome)).toEqual(["removed"]);
    expect(existsSync(path)).toBe(false);
    // The branch with the commit stays.
    expect(fx.repo.git("branch", "--list", "pi-canopy/*")).toContain("pi-canopy/");
  });

  it("goes when the node settles with nothing to land", async () => {
    const path = await folder("edit");
    const cl = makeCleanup();
    settle("dropped");
    expect((await cl.settle(fx.headId)).map((outcome) => outcome.outcome)).toEqual(["removed"]);
    expect(existsSync(path)).toBe(false);
  });

  it("is not touched while the node is active", async () => {
    const path = await folder("edit");
    const cl = makeCleanup();
    expect((await cl.settle(fx.headId)).map((outcome) => outcome.outcome)).toEqual(["skipped"]);
    expect(existsSync(path)).toBe(true);
  });
});

describe("CL-3: only folders core made", () => {
  it("leaves a folder that has no record alone", async () => {
    const mine = join(fx.dir, "hand-made");
    fx.repo.git("worktree", "add", "--quiet", "--detach", mine);
    const cl = makeCleanup();
    settle();
    expect(await cl.settle(fx.headId)).toEqual([]);
    expect(await cl.sweep()).toEqual([]);
    expect(existsSync(mine)).toBe(true);
  });

  it("does not look at a removed worktree again", async () => {
    await folder("scratch");
    const cl = makeCleanup();
    settle();
    await cl.settle(fx.headId);
    expect(await cl.settle(fx.headId)).toEqual([]);
  });

  it("never touches a build node's folder", async () => {
    const path = await folder("build");
    const cl = makeCleanup();
    settle();
    expect(await cl.settle(fx.headId)).toEqual([
      {
        threadId: fx.headId,
        kind: "build",
        outcome: "skipped",
        reason: "a build node's folder is Close's",
      },
    ]);
    expect(existsSync(path)).toBe(true);
  });
});

describe("CL-4: a person's edits", () => {
  it("keeps a folder with an untracked file and says why", async () => {
    const path = await folder("scratch");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(path, "notes.md"), "mine\n");
    const cl = makeCleanup();
    settle();
    const [outcome] = await cl.settle(fx.headId);
    expect(outcome).toMatchObject({ kind: "scratch", outcome: "kept" });
    expect(outcome?.reason).toContain("notes.md");
    expect(existsSync(path)).toBe(true);
    const record = fx.worktreeRecords.get({ threadId: fx.headId, kind: "scratch" });
    expect(record?.keptReason).toBe(outcome?.reason);
    expect(record?.removedAt).toBeNull();
    // A kept folder is not looked at again.
    expect(await cl.settle(fx.headId)).toEqual([]);
  });

  it("keeps a folder whose uncommitted file changed after the last turn", async () => {
    fx.clock.now = Date.now() - 60_000;
    const path = await folder("edit");
    await writeFile(join(path, "README.md"), "changed\n");
    // Everything canopy made is older than the last turn; only this file is newer.
    const cl = makeCleanup();
    settle();
    expect((await cl.settle(fx.headId)).map((outcome) => outcome.outcome)).toEqual(["kept"]);
    expect(await readFile(join(path, "README.md"), "utf8")).toBe("changed\n");
  });

  it("keeps a folder where a file was deleted after the last turn", async () => {
    const path = await folder("edit");
    await new Promise((resolve) => setTimeout(resolve, 20));
    fx.worktreeRecords.markRemoved({ threadId: fx.headId, kind: "edit", at: 1 });
    fx.clock.now = Date.now();
    await folder("edit");
    await new Promise((resolve) => setTimeout(resolve, 20));
    await rm(join(path, "README.md"));
    settle();
    const [outcome] = await makeCleanup().settle(fx.headId);
    expect(outcome).toMatchObject({ outcome: "kept" });
    expect(outcome?.reason).toContain("README.md");
    expect(existsSync(path)).toBe(true);
  });

  it("commits the node's own uncommitted files to its branch, then removes the folder", async () => {
    const made = await fx.worktrees.ensure({ threadId: fx.headId, kind: "edit" });
    if (made.kind !== "ready") throw new Error(made.message);
    await writeFile(join(made.path, "new.ts"), "own\n");
    await rm(join(made.path, "README.md"));
    settle();
    const [outcome] = await makeCleanup().settle(fx.headId);
    expect(outcome).toMatchObject({ outcome: "removed" });
    expect(outcome?.reason).toContain(made.branch);
    expect(existsSync(made.path)).toBe(false);
    expect(fx.repo.git("show", `${made.branch}:new.ts`)).toBe("own\n");
    expect(fx.repo.git("ls-tree", "--name-only", `${made.branch}`)).not.toContain("README.md");
  });

  it("keeps the folder and says why when that commit fails", async () => {
    const path = await folder("edit");
    await writeFile(join(path, "new.ts"), "own\n");
    const lock = fx.repo.git(
      "-C",
      path,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index.lock",
    );
    await writeFile(lock.trim(), "");
    settle();
    const [outcome] = await makeCleanup().settle(fx.headId);
    expect(outcome).toMatchObject({ outcome: "kept" });
    expect(await readFile(join(path, "new.ts"), "utf8")).toBe("own\n");
    const record = fx.worktreeRecords.get({ threadId: fx.headId, kind: "edit" });
    expect(record?.keptReason).toContain("could not be committed");
    expect(record?.removedAt).toBeNull();
  });

  it("keeps uncommitted files and commits of a folder that left its branch", async () => {
    const path = await folder("edit");
    fx.repo.git("-C", path, "checkout", "--quiet", "--detach");
    await writeFile(join(path, "new.ts"), "own\n");
    settle();
    expect(await makeCleanup().settle(fx.headId)).toMatchObject([{ outcome: "kept" }]);
    expect(await readFile(join(path, "new.ts"), "utf8")).toBe("own\n");
  });

  it("does not count ignored files", async () => {
    const path = await folder("scratch");
    await fx.repo.write(".git/info/exclude", "node_modules/\n");
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(join(path, "node_modules/pkg"), { recursive: true });
    await writeFile(join(path, "node_modules/pkg/index.js"), "x\n");
    const cl = makeCleanup();
    settle();
    expect((await cl.settle(fx.headId)).map((outcome) => outcome.outcome)).toEqual(["removed"]);
    expect(existsSync(path)).toBe(false);
  });

  it("keeps a folder with an ignored secret file the checkout does not have", async () => {
    const path = await folder("edit");
    await fx.repo.write(".git/info/exclude", ".env\n");
    await writeFile(join(path, ".env"), "TOKEN=mine\n");
    settle();
    const [outcome] = await makeCleanup().settle(fx.headId);
    expect(outcome).toMatchObject({ outcome: "kept" });
    expect(outcome?.reason).toContain(".env");
    expect(await readFile(join(path, ".env"), "utf8")).toBe("TOKEN=mine\n");
  });

  it.each([true, false])("no other removal takes such a folder (force: %s)", async (force) => {
    const path = await folder("edit");
    await fx.repo.write(".git/info/exclude", ".env\n");
    await writeFile(join(path, ".env"), "TOKEN=mine\n");
    expect(await removeWorktree({ repoPath: fx.repo.path, path, force })).toMatchObject({
      kind: "failed",
      message: expect.stringContaining(".env"),
    });
    expect(await readFile(join(path, ".env"), "utf8")).toBe("TOKEN=mine\n");
  });

  it("removes a folder whose secret file is a copy of the checkout's", async () => {
    const path = await folder("edit");
    await fx.repo.write(".git/info/exclude", ".env\n");
    await fx.repo.write(".env", "TOKEN=same\n");
    await writeFile(join(path, ".env"), "TOKEN=same\n");
    settle();
    expect(await makeCleanup().settle(fx.headId)).toMatchObject([{ outcome: "removed" }]);
    expect(await readFile(join(fx.repo.path, ".env"), "utf8")).toBe("TOKEN=same\n");
  });

  it("keeps a folder whose file changed after canopy last touched it", async () => {
    // The record says canopy last touched the folder a minute ago; the file is newer.
    fx.clock.now = Date.now() - 60_000;
    const path = await folder("scratch");
    const { utimes } = await import("node:fs/promises");
    await utimes(join(path, "README.md"), new Date(), new Date());
    fx.repo.git("-C", path, "update-index", "--refresh");
    const cl = makeCleanup();
    settle();
    const [outcome] = await cl.settle(fx.headId);
    expect(outcome).toMatchObject({ outcome: "kept" });
    expect(outcome?.reason).toContain("README.md");
  });
});

describe("CL-5: the startup sweep", () => {
  it("removes worktrees of settled threads and of threads that no longer exist", async () => {
    const settledPath = await folder("scratch");
    fx.records.createThread({
      id: "t-gone",
      treeId: fx.headId,
      parentId: fx.headId,
      kind: "side_quest",
      title: "Gone",
      mode: "discuss",
    });
    const gonePath = await folder("scratch", "t-gone");
    fx.records.createThread({
      id: "t-live",
      treeId: fx.headId,
      parentId: fx.headId,
      kind: "side_quest",
      title: "Live",
      mode: "discuss",
    });
    const livePath = await folder("scratch", "t-live");
    settle();
    fx.store.db.prepare("DELETE FROM threads WHERE id = ?").run("t-gone");

    const outcomes = await makeCleanup().sweep();
    expect(outcomes.map((outcome) => [outcome.threadId, outcome.outcome]).sort()).toEqual(
      [
        ["t-gone", "removed"],
        ["t-live", "skipped"],
        [fx.headId, "removed"],
      ].sort(),
    );
    expect(existsSync(settledPath)).toBe(false);
    expect(existsSync(gonePath)).toBe(false);
    expect(existsSync(livePath)).toBe(true);
  });

  it("marks a worktree whose folder is already gone as removed", async () => {
    const path = await folder("scratch");
    const { rm } = await import("node:fs/promises");
    await rm(path, { recursive: true });
    settle();
    expect((await makeCleanup().sweep()).map((outcome) => outcome.outcome)).toEqual(["removed"]);
    expect(fx.worktreeRecords.list()).toEqual([]);
  });
});

describe("the startup sweep, for a start that failed after its worktree was made", () => {
  /** A worktree whose thread was never written. */
  async function orphan() {
    const tree = fx.records.getTree(fx.headId);
    if (tree === undefined) throw new Error("no tree");
    const made = await fx.worktrees.ensure({
      threadId: "t-orphan",
      kind: "edit",
      context: { treeId: tree.id, title: "Orphan", repo: tree.repo },
    });
    if (made.kind !== "ready" || made.branch === null) throw new Error("no worktree");
    return { path: made.path, branch: made.branch };
  }
  const sweep = async () => (await makeCleanup().sweep()).map(({ outcome }) => outcome);

  it("removes one without changes", async () => {
    const { path } = await orphan();
    expect(await sweep()).toEqual(["removed"]);
    expect(existsSync(path)).toBe(false);
  });

  it("keeps one with uncommitted files", async () => {
    const { path } = await orphan();
    await writeFile(join(path, "new.ts"), "own\n");
    expect(await sweep()).toEqual(["kept"]);
    expect(await readFile(join(path, "new.ts"), "utf8")).toBe("own\n");
  });

  it("keeps one with commits until another branch holds them", async () => {
    const { path, branch } = await orphan();
    await writeFile(join(path, "new.ts"), "own\n");
    fx.repo.git("-C", path, "add", "-A");
    fx.repo.git("-C", path, "commit", "--quiet", "--no-gpg-sign", "-m", "own");
    expect(await sweep()).toEqual(["skipped"]);
    expect(existsSync(join(path, "new.ts"))).toBe(true);

    fx.repo.git("branch", "saved", branch);
    expect(await sweep()).toEqual(["removed"]);
    expect(fx.repo.git("show", "saved:new.ts")).toBe("own\n");
  });

  it("leaves one made by the running server: its thread may come", async () => {
    const cl = makeCleanup();
    fx.clock.now += 1;
    const { path } = await orphan();
    expect((await cl.sweep()).map(({ outcome }) => outcome)).toEqual(["skipped"]);
    expect(existsSync(path)).toBe(true);
  });
});

describe("CL-6: a reopened node", () => {
  it("gets a fresh worktree on the branch it kept", async () => {
    const first = await fx.worktrees.ensure({ threadId: fx.headId, kind: "edit" });
    if (first.kind !== "ready") throw new Error(first.message);
    const cl = makeCleanup();
    settle();
    await cl.settle(fx.headId);
    expect(existsSync(first.path)).toBe(false);

    fx.clock.now += 1_000;
    fx.records.updateThread({ id: fx.headId, patch: { lifecycle: "active" } });
    const again = await fx.worktrees.ensure({ threadId: fx.headId, kind: "edit" });
    if (again.kind !== "ready") throw new Error(again.message);
    expect(again.created).toBe(true);
    expect(again.path).toBe(first.path);
    expect(again.branch).toBe(first.branch);
    expect(existsSync(again.path)).toBe(true);
    expect(again.record.removedAt).toBeNull();
    expect(again.record.touchedAt).toBe(fx.clock.now);
    expect(fx.records.getThread(fx.headId)?.worktreePath).toBe(first.path);
  });
});

describe("CL-7: a running node", () => {
  async function sessionFor(threadId: string): Promise<SessionId> {
    const started = await fake.start({
      cwd: fx.repo.path,
      systemPrompt: "",
      tools: [],
      guard: { folder: fx.repo.path, writes: true },
      process: "shared",
    });
    if (!started.ok) throw new Error("no session");
    fx.records.updateThread({ id: threadId, patch: { sessionId: started.value } });
    return started.value;
  }

  it("leaves the folder alone while the tree's harness is not loaded", async () => {
    const path = await folder("scratch");
    await sessionFor(fx.headId);
    settle();
    cleanup = createWorktreeCleanup({
      records: fx.records,
      worktrees: fx.worktreeRecords,
      registry: createHarnessRegistry([]),
      log: pino({ level: "silent" }),
    });
    expect(await cleanup.settle(fx.headId)).toMatchObject([
      { outcome: "skipped", reason: expect.stringContaining("not loaded") },
    ]);
    expect(existsSync(path)).toBe(true);
  });

  it("waits while a turn runs, then removes the folder", async () => {
    const path = await folder("scratch");
    const sessionId = await sessionFor(fx.headId);
    fake.script([
      {
        steps: [
          { kind: "text", text: "before" },
          { kind: "hold" },
          { kind: "text", text: "after" },
        ],
        usage: null,
      },
    ]);
    const log: string[] = [];
    const subscribed = fake.subscribe({ sessionId, listener: (event) => log.push(event.type) });
    if (!subscribed.ok) throw new Error("no session");
    await fake.deliver({
      sessionId,
      requestId: RequestIdSchema.parse("r1"),
      parts: [{ type: "text", markdown: "go" }],
      whenBusy: "followUp",
    });
    await vi.waitFor(() => expect(log).toContain("textDelta"));

    const cl = makeCleanup();
    settle();
    expect(await cl.settle(fx.headId)).toEqual([
      {
        threadId: fx.headId,
        kind: "scratch",
        outcome: "waiting",
        reason: "the node is still running",
      },
    ]);
    expect(existsSync(path)).toBe(true);

    fake.release({ sessionId });
    await vi.waitFor(() => expect(log).toContain("turnEnded"));
    expect((await cl.settle(fx.headId)).map((outcome) => outcome.outcome)).toEqual(["removed"]);
    expect(existsSync(path)).toBe(false);
  });

  it("waits for a command left running, and goes on its own after that ends", async () => {
    const path = await folder("edit");
    const sessionId = await sessionFor(fx.headId);
    fake.setCommandAges({ sessionId, ages: [1000] });
    const cl = makeCleanup(20);
    settle();
    expect(await cl.settle(fx.headId)).toEqual([
      {
        threadId: fx.headId,
        kind: "edit",
        outcome: "waiting",
        reason: "the node is still running",
      },
    ]);
    expect(existsSync(path)).toBe(true);

    // No turn and no record change follows.
    fake.setCommandAges({ sessionId, ages: [] });
    await vi.waitFor(() => expect(fx.worktreeRecords.list()).toEqual([]));
    expect(existsSync(path)).toBe(false);
  });

  it("waits for background work and retries on its own", async () => {
    const path = await folder("scratch");
    const sessionId = await sessionFor(fx.headId);
    fake.script([
      {
        steps: [
          { kind: "background", runId: "bg-1", runKind: "subagent", label: "Scout" },
          { kind: "text", text: "spawned" },
        ],
        usage: null,
      },
    ]);
    const log: string[] = [];
    fake.subscribe({ sessionId, listener: (event) => log.push(event.type) });
    await fake.deliver({
      sessionId,
      requestId: RequestIdSchema.parse("r1"),
      parts: [{ type: "text", markdown: "spawn" }],
      whenBusy: "followUp",
    });
    await vi.waitFor(() => expect(log).toContain("backgroundBusy"));
    await vi.waitFor(() => expect(log).toContain("turnEnded"));

    const cl = makeCleanup(20);
    settle();
    expect((await cl.settle(fx.headId)).map((outcome) => outcome.outcome)).toEqual(["waiting"]);
    expect(existsSync(path)).toBe(true);

    fake.finishBackground({ sessionId, runId: "bg-1" });
    // The record goes after the folder, so wait for the record.
    await vi.waitFor(() => expect(fx.worktreeRecords.list()).toEqual([]));
    expect(existsSync(path)).toBe(false);
  });
});
