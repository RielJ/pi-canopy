/** What cleanup does with a node's temporary files, on a real git repo and the fake harness. */
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import { RequestIdSchema } from "@/features/harness/port/ids";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { createWorktreeCleanup, type WorktreeCleanup } from "../cleanup";
import { discardWorktree } from "../discard-worktree";
import { ensureWorkFolder } from "../work-folder-disk";
import { editedSince, removeWorktree, shelveWorktree, unsavedSecrets } from "../worktree-git";
import { shortThreadId } from "../worktrees";
import { createWorktreeFixture, type WorktreeFixture } from "./worktree-testing";

let fx: WorktreeFixture;
let fake: FakeHarness;
let cleanup: WorktreeCleanup;
const openShells = new Set<string>();

function makeCleanup(): WorktreeCleanup {
  return createWorktreeCleanup({
    records: fx.records,
    worktrees: fx.worktreeRecords,
    registry: createHarnessRegistry([{ harness: fake }]),
    shells: { isOpenIn: (path) => openShells.has(path) },
    log: pino({ level: "silent" }),
    now: () => fx.clock.now,
    retryMs: 20,
  });
}

beforeEach(async () => {
  fx = await createWorktreeFixture();
  fake = new FakeHarness();
  cleanup = makeCleanup();
  openShells.clear();
});
afterEach(async () => {
  cleanup.stop();
  await fx.close();
});

async function put(folder: string, file: string, text = "x\n"): Promise<string> {
  const path = join(folder, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return path;
}

describe("a worktree", () => {
  let path: string;
  beforeEach(async () => {
    await fx.repo.write(".gitignore", ".env\n");
    fx.repo.commit("ignore");
    const made = await fx.worktrees.ensure({ threadId: fx.headId, kind: "edit", base: "main" });
    if (made.kind !== "ready") throw new Error(made.message);
    path = made.path;
    const scratch = await ensureWorkFolder({ checkout: path, area: "tmp" }, { create: true });
    if (scratch.kind !== "ready") throw new Error("no scratch folder");
  });
  const remove = () => removeWorktree({ repoPath: fx.repo.path, path });
  const secrets = () => unsavedSecrets({ repoPath: fx.repo.path, path });

  it("goes with a secret among the temporary files", async () => {
    await put(path, ".pi/canopy/tmp/.env");
    await put(path, ".pi/canopy/tmp/deep/id_rsa");
    expect(await secrets()).toEqual({ kind: "ok", files: [] });
    expect(await remove()).toEqual({ kind: "ok", removed: true });
    expect(existsSync(path)).toBe(false);
  });

  it.each([".env", ".pi/canopy/.env", ".pi/canopy/other/.env"])(
    "stays with a secret in %s, and keeps its temporary files",
    async (file) => {
      await put(path, file);
      const kept = await put(path, ".pi/canopy/tmp/note");
      expect(await secrets()).toEqual({ kind: "ok", files: [file] });
      expect(await remove()).toMatchObject({ kind: "failed" });
      expect(existsSync(kept)).toBe(true);
    },
  );

  it("stays with a secret under a `.pi/canopy` that is ignored as a whole", async () => {
    await put(path, ".gitignore", ".env\n.pi/canopy/\n");
    await put(path, ".pi/canopy/other/.env");
    expect(await secrets()).toEqual({ kind: "ok", files: [".pi/canopy/other/.env"] });
  });

  it("does not take a late temporary file for a person's edit, or commit one", async () => {
    // The node deleted the ignore file, then wrote there again.
    await rm(join(path, ".pi/canopy"), { recursive: true });
    const late = await put(path, ".pi/canopy/tmp/late.txt");
    await utimes(late, new Date(), new Date());
    expect(await editedSince({ path, since: Date.now() - 60_000 })).toMatchObject({
      files: expect.not.arrayContaining([".pi/canopy/tmp/late.txt"]),
    });
    await rm(join(path, ".pi/canopy/tmp/.gitignore"));
    await put(path, "work.txt");
    const shelved = await shelveWorktree({ repoPath: fx.repo.path, path, commitWip: true });
    if (shelved.kind !== "ok" || shelved.wip === undefined) throw new Error("no commit");
    expect(fx.repo.git("show", "--name-only", "--format=", shelved.wip).trim()).toBe("work.txt");
    expect(existsSync(path)).toBe(false);
  });

  it("goes with a nested repo and read-only folders in it", async () => {
    const nested = join(path, ".pi/canopy/tmp/repo");
    await put(nested, "a.txt");
    fx.repo.git("init", "--quiet", nested);
    fx.repo.git("-C", nested, "add", "-A");
    const outside = join(fx.dir, "outside");
    await mkdir(outside);
    await chmod(outside, 0o500);
    await symlink(outside, join(nested, "link"));
    const file = await put(path, ".pi/canopy/tmp/locked/in/f");
    await chmod(file, 0o400);
    await chmod(dirname(file), 0o500);
    await chmod(join(path, ".pi/canopy/tmp/locked"), 0o000);
    expect(await remove()).toEqual({ kind: "ok", removed: true });
    expect(existsSync(path)).toBe(false);
    expect(existsSync(outside)).toBe(true);
  });

  it("is discarded with temporary files whose ignore file is gone", async () => {
    await put(path, ".pi/canopy/tmp/f");
    await rm(join(path, ".pi/canopy/tmp/.gitignore"));
    expect(await discardWorktree({ repoPath: fx.repo.path, path })).toBeUndefined();
    expect(existsSync(path)).toBe(false);
  });
});

describe("the files a tree shares", () => {
  const mine = () => join(fx.repo.path, ".pi/canopy/shared", shortThreadId(fx.headId));
  const make = async (name = shortThreadId(fx.headId)) => {
    const folder = { checkout: fx.repo.path, area: "shared", name } as const;
    const made = await ensureWorkFolder(folder, { create: true });
    if (made.kind !== "ready") throw new Error("not made");
    return put(made.path, "f");
  };
  const patch = (id: string, change: Parameters<typeof fx.records.updateThread>[0]["patch"]) =>
    fx.records.updateThread({ id, patch: change });
  const settle = () => cleanup.settle(fx.headId);
  const outcome = (what: string) => [{ kind: "treeShared", outcome: what }];

  beforeEach(async () => {
    fx.records.createThread({
      id: "t-child",
      treeId: fx.headId,
      parentId: fx.headId,
      kind: "side_quest",
      title: "Child",
      mode: "build",
    });
    await make();
  });

  it("stay while one node is open, whichever it is", async () => {
    patch("t-child", { lifecycle: "completed" });
    expect(await cleanup.settle("t-child")).toEqual([]);
    expect(await settle()).toEqual([]);
    patch("t-child", { lifecycle: "active" });
    patch(fx.headId, { archived: true });
    expect(await settle()).toEqual([]);
    expect(existsSync(mine())).toBe(true);
  });

  it("go when the last node settles, without being asked, and leave another tree's", async () => {
    const other = await make("other1");
    cleanup.start();
    patch(fx.headId, { archived: true });
    await settle();
    expect(existsSync(mine())).toBe(true);
    patch("t-child", { lifecycle: "dropped" });
    await vi.waitFor(() => expect(existsSync(mine())).toBe(false));
    expect(existsSync(other)).toBe(true);
    expect(fx.repo.git("status", "--porcelain")).toBe("");
  });

  it("go when the last open node is deleted", async () => {
    cleanup.start();
    patch(fx.headId, { archived: true });
    fx.records.deleteThreads({ treeId: fx.headId, ids: ["t-child"] });
    await vi.waitFor(() => expect(existsSync(mine())).toBe(false));
  });

  const close = () => {
    const closed = { outcome: "done", reason: null, at: fx.clock.now } as const;
    fx.records.updateTree({ id: fx.headId, patch: { closed } });
  };

  it("are swept at the next start, and `.pi/canopy` with them", async () => {
    close();
    expect(await makeCleanup().sweep()).toMatchObject(outcome("removed"));
    expect(existsSync(join(fx.repo.path, ".pi/canopy"))).toBe(false);
  });

  it("are swept when the tree ended by its nodes", async () => {
    patch(fx.headId, { archived: true });
    patch("t-child", { lifecycle: "completed" });
    expect(await makeCleanup().sweep()).toMatchObject(outcome("removed"));
  });

  it("keep `.pi/canopy` when only the head's temporary files go", async () => {
    const place = { checkout: fx.repo.path, name: shortThreadId(fx.headId) };
    await ensureWorkFolder({ ...place, area: "tmp" }, { create: true });
    patch(fx.headId, { archived: true });
    expect(await settle()).toMatchObject([{ kind: "projectScratch", outcome: "removed" }]);
    expect(existsSync(join(fx.repo.path, ".pi/canopy/tmp"))).toBe(false);
    expect(existsSync(join(mine(), "f"))).toBe(true);
  });

  it("wait for a shell in a worktree of any node", async () => {
    const made = await fx.worktrees.ensure({ threadId: "t-child", kind: "build", base: "main" });
    if (made.kind !== "ready") throw new Error(made.message);
    openShells.add(made.path);
    close();
    expect(await settle()).toMatchObject(outcome("waiting"));
    expect(existsSync(mine())).toBe(true);
    openShells.clear();
    await vi.waitFor(() => expect(existsSync(mine())).toBe(false));
  });

  it("wait for a running turn of any node", async () => {
    const started = await fake.start({
      cwd: fx.repo.path,
      systemPrompt: "",
      tools: [],
      guard: { folder: fx.repo.path, writes: true },
      process: "shared",
    });
    if (!started.ok) throw new Error("no session");
    const sessionId = started.value;
    patch("t-child", { sessionId });
    fake.script([{ steps: [{ kind: "hold" }], usage: null }]);
    await fake.deliver({
      sessionId,
      requestId: RequestIdSchema.parse("r1"),
      parts: [{ type: "text", markdown: "go" }],
      whenBusy: "followUp",
    });
    close();
    expect(await settle()).toMatchObject(outcome("waiting"));
    expect(existsSync(mine())).toBe(true);
    fake.release({ sessionId });
    await vi.waitFor(() => expect(existsSync(mine())).toBe(false));
  });

  it("stay when a node reopens while the tree is checked", async () => {
    patch(fx.headId, { archived: true });
    patch("t-child", { lifecycle: "completed" });
    let settled: Promise<unknown> | undefined;
    await cleanup.whileIdle(["t-child"], async () => {
      settled = settle();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(existsSync(mine())).toBe(true);
      patch("t-child", { lifecycle: "active" });
    });
    expect(await settled).toEqual([]);
    expect(existsSync(join(mine(), "f"))).toBe(true);
  });

  it("are not deleted through a link", async () => {
    const elsewhere = join(fx.dir, "elsewhere");
    const target = await put(elsewhere, `${shortThreadId(fx.headId)}/f`, "keep");
    await rm(join(fx.repo.path, ".pi/canopy/shared"), { recursive: true });
    await symlink(elsewhere, join(fx.repo.path, ".pi/canopy/shared"));
    close();
    expect(await settle()).toEqual([]);
    expect(await readFile(target, "utf8")).toBe("keep");
  });
});

describe("the project folder", () => {
  const mine = () => join(fx.repo.path, ".pi/canopy/tmp", shortThreadId(fx.headId));
  const make = async (name = shortThreadId(fx.headId)) => {
    const folder = { checkout: fx.repo.path, area: "tmp", name } as const;
    const made = await ensureWorkFolder(folder, { create: true });
    if (made.kind !== "ready") throw new Error("not made");
    await put(made.path, "f");
    return made.path;
  };
  const settle = () => cleanup.settle(fx.headId);
  const complete = () =>
    fx.records.updateThread({ id: fx.headId, patch: { lifecycle: "completed" } });
  const removed = [{ threadId: expect.any(String), kind: "projectScratch", outcome: "removed" }];

  it.each([{ lifecycle: "completed" }, { lifecycle: "dropped" }, { archived: true }] as const)(
    "loses the head's files, and `.pi/canopy` with them, on %o",
    async (patch) => {
      await make();
      expect(await settle()).toEqual([]);
      expect(existsSync(mine())).toBe(true);
      fx.records.updateThread({ id: fx.headId, patch });
      expect(await settle()).toEqual(removed);
      expect(existsSync(join(fx.repo.path, ".pi/canopy"))).toBe(false);
      expect(await settle()).toEqual([]);
    },
  );

  it("keeps the project's own files in `.pi`", async () => {
    await make();
    const own = await put(fx.repo.path, ".pi/settings.json");
    complete();
    expect(await settle()).toEqual(removed);
    expect(existsSync(join(fx.repo.path, ".pi/canopy"))).toBe(false);
    expect(existsSync(own)).toBe(true);
  });

  it("loses them when its tree is closed, without being asked", async () => {
    await make();
    cleanup.start();
    const closed = { outcome: "done", reason: null, at: fx.clock.now } as const;
    fx.records.updateTree({ id: fx.headId, patch: { closed } });
    await vi.waitFor(() => expect(existsSync(mine())).toBe(false));
  });

  it("keeps what another session or the user has there", async () => {
    await make();
    const other = await make("other1");
    const own = await put(fx.repo.path, ".pi/canopy/notes.md");
    complete();
    await settle();
    expect(existsSync(mine())).toBe(false);
    expect(existsSync(join(other, "f"))).toBe(true);
    expect(fx.repo.git("status", "--porcelain")).not.toContain("tmp");
    await rm(other, { recursive: true });
    expect(existsSync(own)).toBe(true);
  });

  it("does not delete through a link, or what git tracks", async () => {
    const elsewhere = join(fx.dir, "elsewhere");
    const target = await put(elsewhere, `${shortThreadId(fx.headId)}/f`, "keep");
    await mkdir(join(fx.repo.path, ".pi/canopy"), { recursive: true });
    await symlink(elsewhere, join(fx.repo.path, ".pi/canopy/tmp"));
    complete();
    expect(await settle()).toEqual([]);
    expect(await readFile(target, "utf8")).toBe("keep");

    await rm(join(fx.repo.path, ".pi/canopy"), { recursive: true });
    const tracked = await put(mine(), "f");
    fx.repo.commit("tracked");
    expect(await settle()).toEqual([]);
    expect(existsSync(tracked)).toBe(true);
  });

  it("waits for an open shell", async () => {
    await make();
    openShells.add(fx.repo.path);
    complete();
    expect(await settle()).toMatchObject([{ outcome: "waiting" }]);
    expect(existsSync(mine())).toBe(true);
    openShells.clear();
    await vi.waitFor(() => expect(existsSync(mine())).toBe(false));
  });

  it("waits for a running turn", async () => {
    await make();
    const started = await fake.start({
      cwd: fx.repo.path,
      systemPrompt: "",
      tools: [],
      guard: { folder: fx.repo.path, writes: true },
      process: "shared",
    });
    if (!started.ok) throw new Error("no session");
    const sessionId = started.value;
    fx.records.updateThread({ id: fx.headId, patch: { sessionId } });
    fake.script([{ steps: [{ kind: "hold" }], usage: null }]);
    await fake.deliver({
      sessionId,
      requestId: RequestIdSchema.parse("r1"),
      parts: [{ type: "text", markdown: "go" }],
      whenBusy: "followUp",
    });
    complete();
    expect(await settle()).toMatchObject([{ outcome: "waiting" }]);
    expect(existsSync(mine())).toBe(true);
    fake.release({ sessionId });
    await vi.waitFor(() => expect(existsSync(mine())).toBe(false));
  });

  it("waits for background work, as do the files the tree shares", async () => {
    await make();
    const shared = { checkout: fx.repo.path, area: "shared", name: shortThreadId(fx.headId) };
    const made = await ensureWorkFolder({ ...shared, area: "shared" }, { create: true });
    if (made.kind !== "ready") throw new Error("not made");
    await put(made.path, "f");
    const started = await fake.start({
      cwd: fx.repo.path,
      systemPrompt: "",
      tools: [],
      guard: { folder: fx.repo.path, writes: true },
      process: "shared",
    });
    if (!started.ok) throw new Error("no session");
    const sessionId = started.value;
    fx.records.updateThread({ id: fx.headId, patch: { sessionId } });
    const step = {
      kind: "background",
      runId: "bg-1",
      runKind: "subagent",
      label: "Scout",
    } as const;
    fake.script([{ steps: [step, { kind: "text", text: "spawned" }], usage: null }]);
    const seen: string[] = [];
    fake.subscribe({ sessionId, listener: (event) => seen.push(event.type) });
    await fake.deliver({
      sessionId,
      requestId: RequestIdSchema.parse("r1"),
      parts: [{ type: "text", markdown: "go" }],
      whenBusy: "followUp",
    });
    await vi.waitFor(() => expect(seen).toContain("turnEnded"));
    complete();
    expect(await settle()).toMatchObject([
      { kind: "projectScratch", outcome: "waiting" },
      { kind: "treeShared", outcome: "waiting" },
    ]);
    expect([mine(), made.path].map((path) => existsSync(path))).toEqual([true, true]);
    fake.finishBackground({ sessionId, runId: "bg-1" });
    await vi.waitFor(() =>
      expect([mine(), made.path].map((path) => existsSync(path))).toEqual([false, false]),
    );
  });

  it("is swept at the next start", async () => {
    await make();
    complete();
    expect(await makeCleanup().sweep()).toEqual(removed);
    expect(existsSync(mine())).toBe(false);
  });
});
