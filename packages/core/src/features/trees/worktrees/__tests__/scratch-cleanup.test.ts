/** What cleanup does with a node's temporary files, on a real git repo and the fake harness. */
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ensureWorkFolder } from "@pi-canopy/host/protocol/work-folders";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import { RequestIdSchema } from "@/features/harness/port/ids";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { createWorktreeCleanup, type WorktreeCleanup } from "../cleanup";
import { discardWorktree } from "../discard-worktree";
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
    await put(path, ".canopy/tmp/.env");
    await put(path, ".canopy/tmp/deep/id_rsa");
    expect(await secrets()).toEqual({ kind: "ok", files: [] });
    expect(await remove()).toEqual({ kind: "ok", removed: true });
    expect(existsSync(path)).toBe(false);
  });

  it.each([".env", ".canopy/.env", ".canopy/other/.env"])(
    "stays with a secret in %s, and keeps its temporary files",
    async (file) => {
      await put(path, file);
      const kept = await put(path, ".canopy/tmp/note");
      expect(await secrets()).toEqual({ kind: "ok", files: [file] });
      expect(await remove()).toMatchObject({ kind: "failed" });
      expect(existsSync(kept)).toBe(true);
    },
  );

  it("stays with a secret under a `.canopy` that is ignored as a whole", async () => {
    await put(path, ".gitignore", ".env\n.canopy/\n");
    await put(path, ".canopy/other/.env");
    expect(await secrets()).toEqual({ kind: "ok", files: [".canopy/other/.env"] });
  });

  it("does not take a late temporary file for a person's edit, or commit one", async () => {
    // The node deleted the ignore file, then wrote there again.
    await rm(join(path, ".canopy"), { recursive: true });
    const late = await put(path, ".canopy/tmp/late.txt");
    await utimes(late, new Date(), new Date());
    expect(await editedSince({ path, since: Date.now() - 60_000 })).toMatchObject({
      files: expect.not.arrayContaining([".canopy/tmp/late.txt"]),
    });
    await rm(join(path, ".canopy/tmp/.gitignore"));
    await put(path, "work.txt");
    const shelved = await shelveWorktree({ repoPath: fx.repo.path, path, commitWip: true });
    if (shelved.kind !== "ok" || shelved.wip === undefined) throw new Error("no commit");
    expect(fx.repo.git("show", "--name-only", "--format=", shelved.wip).trim()).toBe("work.txt");
    expect(existsSync(path)).toBe(false);
  });

  it("goes with a nested repo and read-only folders in it", async () => {
    const nested = join(path, ".canopy/tmp/repo");
    await put(nested, "a.txt");
    fx.repo.git("init", "--quiet", nested);
    fx.repo.git("-C", nested, "add", "-A");
    const outside = join(fx.dir, "outside");
    await mkdir(outside);
    await chmod(outside, 0o500);
    await symlink(outside, join(nested, "link"));
    const file = await put(path, ".canopy/tmp/locked/in/f");
    await chmod(file, 0o400);
    await chmod(dirname(file), 0o500);
    await chmod(join(path, ".canopy/tmp/locked"), 0o000);
    expect(await remove()).toEqual({ kind: "ok", removed: true });
    expect(existsSync(path)).toBe(false);
    expect(existsSync(outside)).toBe(true);
  });

  it("is discarded with temporary files whose ignore file is gone", async () => {
    await put(path, ".canopy/tmp/f");
    await rm(join(path, ".canopy/tmp/.gitignore"));
    expect(await discardWorktree({ repoPath: fx.repo.path, path })).toBeUndefined();
    expect(existsSync(path)).toBe(false);
  });
});

describe("the project folder", () => {
  const mine = () => join(fx.repo.path, ".canopy/tmp", shortThreadId(fx.headId));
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
    "loses the head's files, and `.canopy` with them, on %o",
    async (patch) => {
      await make();
      expect(await settle()).toEqual([]);
      expect(existsSync(mine())).toBe(true);
      fx.records.updateThread({ id: fx.headId, patch });
      expect(await settle()).toEqual(removed);
      expect(existsSync(join(fx.repo.path, ".canopy"))).toBe(false);
      expect(await settle()).toEqual([]);
    },
  );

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
    const own = await put(fx.repo.path, ".canopy/notes.md");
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
    await mkdir(join(fx.repo.path, ".canopy"));
    await symlink(elsewhere, join(fx.repo.path, ".canopy/tmp"));
    complete();
    expect(await settle()).toEqual([]);
    expect(await readFile(target, "utf8")).toBe("keep");

    await rm(join(fx.repo.path, ".canopy"), { recursive: true });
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

  it("is swept at the next start", async () => {
    await make();
    complete();
    expect(await makeCleanup().sweep()).toEqual(removed);
    expect(existsSync(mine())).toBe(false);
  });
});
