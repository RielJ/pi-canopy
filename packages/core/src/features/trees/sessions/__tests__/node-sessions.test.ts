/** Where a node's session runs, which prompt and tools it gets, and how it is attached again. */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Harness } from "@/features/harness/port/harness";
import { runGit } from "@/lib/git/run-git";
import type { RunSettings } from "../../records/run-settings";
import type { ThreadRole } from "../../roles/roles";
import { toolNamesFor } from "../../tools/tool-list";
import { createWorktreeCleanup } from "../../worktrees/cleanup";
import { removeWorktree } from "../../worktrees/worktree-git";
import { shortThreadId } from "../../worktrees/worktrees";
import { createNodeFixture, type NodeFixture, toolNames } from "./node-testing";

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
});
afterEach(() => fx.close());

function addChild(id: string, role: ThreadRole): void {
  fx.records.createThread({
    id,
    treeId: fx.headId,
    parentId: fx.headId,
    kind: "side_quest",
    title: id,
    mode: role === "build" ? "build" : "discuss",
    role,
  });
}

describe("a cleared model or thinking level (F116)", () => {
  const BIG = { provider: "fake", id: "big" };
  const SMALL = { provider: "fake", id: "small" };

  /** The model and level calls the harness gets from now on, in order. */
  function callsTo(fake: NodeFixture["fake"]): unknown[] {
    const { setModel, setThinking } = fake.capabilities;
    if (!setModel.on || !setThinking.on) throw new Error("the fake sets both");
    const calls: unknown[] = [];
    const setsModel = setModel.setModel.bind(setModel);
    const setsThinking = setThinking.setThinking.bind(setThinking);
    vi.spyOn(setModel, "setModel").mockImplementation((args) => {
      calls.push({ model: args.model });
      return setsModel(args);
    });
    vi.spyOn(setThinking, "setThinking").mockImplementation((args) => {
      calls.push({ level: args.level });
      return setsThinking(args);
    });
    return calls;
  }

  /** Opens the head's session for a turn with these settings. */
  async function turnWith(runSettings: RunSettings, nodes = fx.nodes): Promise<void> {
    fx.records.updateThread({ id: fx.headId, patch: { runSettings } });
    const session = await nodes.sessions.sessionForTurn(fx.headId);
    if (!session.ok) throw new Error(session.error.message);
  }

  it("puts a cleared model back on the default, once", async () => {
    await turnWith({ model: BIG, thinkingLevel: "high" });
    const calls = callsTo(fx.fake);
    await turnWith({ thinkingLevel: "high" });
    // The model can change the level, so the level is set again.
    expect(calls).toEqual([{ model: null }, { level: "high" }]);
    await turnWith({ thinkingLevel: "high" });
    expect(calls).toHaveLength(2);
  });

  it("puts a cleared level back on the default, once", async () => {
    await turnWith({ model: BIG, thinkingLevel: "high" });
    const calls = callsTo(fx.fake);
    await turnWith({ model: BIG });
    await turnWith({ model: BIG });
    expect(calls).toEqual([{ level: null }]);
  });

  it("asks for the new model's default level when none is set", async () => {
    await turnWith({ model: BIG });
    const calls = callsTo(fx.fake);
    await turnWith({ model: SMALL });
    expect(calls).toEqual([{ model: SMALL }, { level: null }]);
  });

  it("clears both on a session attached after a restart, once", async () => {
    await turnWith({ model: BIG, thinkingLevel: "high" });
    const { fake, nodes } = await fx.restart();
    const calls = callsTo(fake);
    await turnWith({}, nodes);
    await turnWith({}, nodes);
    expect(calls).toEqual([{ model: null }, { level: null }]);
  });

  it("leaves a session it just started without a model alone", async () => {
    const calls = callsTo(fx.fake);
    await turnWith({});
    await turnWith({});
    expect(calls).toEqual([]);
  });
});

describe("startHead", () => {
  it("starts a new tree's head with the lead's tools before its records exist", async () => {
    const repo = { path: fx.repo.path, baseBranch: "main", baseSha: fx.baseSha };
    const head = await fx.nodes.sessions.startHead({
      id: "t-new",
      title: "New",
      harness: "pi",
      repo,
      mode: "discuss",
    });
    expect(head).toMatchObject({ ok: true, value: { worktreePath: null } });
    const request = fx.started.mock.calls[0]?.[0];
    expect(request?.cwd).toBe(fx.repo.path);
    expect(toolNames(request?.tools)).toEqual(toolNamesFor({ role: "lead", isHead: true }));
    expect(fx.records.getThread("t-new")).toBeUndefined();
  });
});

describe("a head that fails to start leaves nothing behind (F151)", () => {
  const git = async (...args: string[]): Promise<string> => {
    const result = await runGit({ cwd: fx.repo.path, args });
    if (result.kind !== "ok") throw new Error(`git ${args.join(" ")} failed`);
    return result.stdout;
  };
  const places = async () => [
    await git("worktree", "list", "--porcelain"),
    await git("branch", "--list"),
  ];
  const startHead = () =>
    fx.nodes.sessions.startHead({
      id: "t-new",
      title: "New",
      harness: "pi",
      repo: { path: fx.repo.path, baseBranch: "main", baseSha: fx.baseSha },
      mode: "build",
      thinkingLevel: "high",
    });
  const refuseLevel = () => {
    const { setThinking } = fx.fake.capabilities;
    if (!setThinking.on) throw new Error("the fake sets the level");
    vi.spyOn(setThinking, "setThinking").mockRejectedValue(new Error("no such level"));
  };

  it("removes the session and the worktree when the harness refuses the settings", async () => {
    const before = await places();
    refuseLevel();
    expect(await startHead()).toMatchObject({ ok: false, error: { kind: "settings_refused" } });
    expect(fx.started.mock.calls[0]?.[0].cwd).not.toBe(fx.repo.path);
    expect(fx.fake.store.sessions.size).toBe(0);
    expect(await places()).toEqual(before);
  });

  it("removes the worktree when the session does not start", async () => {
    const before = await places();
    // The fake's own `start` cannot fail.
    const harness: Harness = fx.fake;
    vi.spyOn(harness, "start").mockResolvedValueOnce({
      ok: false,
      error: { kind: "unavailable", reason: "No pi.", fixHint: "Install it." },
    });
    expect(await startHead()).toMatchObject({ ok: false, error: { kind: "harness_unavailable" } });
    expect(await places()).toEqual(before);

    fx.started.mockRejectedValueOnce(new Error("the host broke"));
    await expect(startHead()).rejects.toThrow("the host broke");
    expect(await places()).toEqual(before);
  });

  it("logs each cleanup that fails, and still answers with the start's error", async () => {
    const warn = vi.spyOn(fx.log, "warn");
    refuseLevel();
    vi.spyOn(fx.fake, "discard").mockImplementation(async () => {
      // Git keeps a worktree with a file it does not know.
      writeFileSync(join(fx.started.mock.calls[0]?.[0].cwd ?? "", "kept.txt"), "mine");
      throw new Error("the host broke");
    });
    expect(await startHead()).toMatchObject({ ok: false, error: { kind: "settings_refused" } });
    expect(existsSync(fx.started.mock.calls[0]?.[0].cwd ?? "")).toBe(true);
    expect(warn.mock.calls.map(([, message]) => message)).toEqual([
      "discarding a session failed",
      "removing the worktree of a head that did not start failed",
    ]);
  });
});

describe("ensureSession", () => {
  it("starts the head with the lead's prompt and tools, in its worktree", async () => {
    const session = await fx.nodes.sessions.ensureSession(fx.headId);
    if (!session.ok) throw new Error(session.error.message);
    const head = fx.records.getThread(fx.headId);
    expect(head).toMatchObject({ role: "lead", sessionId: session.value.sessionId });
    const request = fx.started.mock.calls[0]?.[0];
    expect(request?.cwd).toBe(head?.worktreePath);
    expect(request?.systemPrompt).toContain("You lead.");
    expect(request?.systemPrompt).toContain("the tree's HEAD");
    expect(toolNames(request?.tools)).toEqual(toolNamesFor({ role: "lead", isHead: true }));
  });

  it("gives a build child its own worktree and a discuss child its parent's", async () => {
    addChild("t-build", "build");
    addChild("t-talk", "discuss");
    await fx.nodes.sessions.ensureSession("t-build");
    await fx.nodes.sessions.ensureSession("t-talk");
    const [build, talk] = fx.started.mock.calls.map(([request]) => request);
    expect(build?.cwd).toBe(fx.worktreeRecords.get({ threadId: "t-build", kind: "edit" })?.path);
    expect(build?.systemPrompt).toContain("You build.");
    expect(toolNames(build?.tools)).toEqual(toolNamesFor({ role: "build", isHead: false }));
    expect(talk?.cwd).toBe(fx.records.getThread(fx.headId)?.worktreePath);
    expect(talk?.cwd).not.toBe(build?.cwd);
    expect(toolNames(talk?.tools)).toEqual(toolNamesFor({ role: "discuss", isHead: false }));
  });

  it("attaches a thread that has a session and passes its tools again", async () => {
    await fx.nodes.sessions.ensureSession(fx.headId);
    const after = await fx.restart();
    const again = await after.nodes.sessions.ensureSession(fx.headId);
    expect(again.ok).toBe(true);
    expect(after.started).not.toHaveBeenCalled();
    const request = after.attached.mock.calls[0]?.[0];
    expect(request?.sessionId).toBe(fx.records.getThread(fx.headId)?.sessionId);
    expect(toolNames(request?.tools)).toEqual(toolNamesFor({ role: "lead", isHead: true }));
  });

  it("starts one session for two callers at once", async () => {
    const [one, two] = await Promise.all([
      fx.nodes.sessions.ensureSession(fx.headId),
      fx.nodes.sessions.ensureSession(fx.headId),
    ]);
    expect(one).toEqual(two);
    expect(fx.started).toHaveBeenCalledTimes(1);
  });

  it("says so when the thread is unknown or the harness lost the session", async () => {
    expect(await fx.nodes.sessions.ensureSession("t-none")).toMatchObject({
      ok: false,
      error: { kind: "no_thread" },
    });
    await fx.nodes.sessions.ensureSession(fx.headId);
    fx.fake.store.sessions.clear();
    const after = await fx.restart();
    expect(await after.nodes.sessions.ensureSession(fx.headId)).toMatchObject({
      ok: false,
      error: { kind: "session_gone" },
    });
  });
});

describe("a node's folders for files that are not the project's", () => {
  /** Opens the node's session for a turn; returns the folder it works in. */
  async function turn(threadId: string, nodes = fx.nodes): Promise<string> {
    const session = await nodes.sessions.sessionForTurn(threadId);
    if (!session.ok) throw new Error(session.error.message);
    return fx.records.getThread(threadId)?.worktreePath ?? fx.repo.path;
  }
  const status = async (cwd: string): Promise<string> => {
    const args = ["status", "--porcelain", "--untracked-files=all"];
    const result = await runGit({ cwd, args });
    if (result.kind !== "ok") throw new Error("git status failed");
    return result.stdout;
  };

  it("is there at every turn, also when it was deleted and after a restart", async () => {
    addChild("t-build", "build");
    const folder = await turn("t-build");
    const scratch = join(folder, ".pi/canopy/tmp");
    expect(existsSync(scratch)).toBe(true);

    rmSync(join(folder, ".pi/canopy"), { recursive: true });
    await turn("t-build");
    writeFileSync(join(scratch, "x"), "x");
    expect(await status(folder)).toBe("");

    // As for a session from before the folder existed.
    rmSync(join(folder, ".pi/canopy"), { recursive: true });
    const { nodes } = await fx.restart();
    await turn("t-build", nodes);
    expect(existsSync(scratch)).toBe(true);
  });

  it("is the head's own in the project folder, and a node that only reads has none", async () => {
    fx.records.updateThread({ id: fx.headId, patch: { mode: "discuss" } });
    await turn(fx.headId);
    expect(existsSync(join(fx.repo.path, ".pi/canopy"))).toBe(false);

    fx.records.updateTree({ id: fx.headId, patch: { buildChoice: "project_folder" } });
    await turn(fx.headId);
    const name = shortThreadId(fx.headId);
    expect(existsSync(join(fx.repo.path, ".pi/canopy/tmp", name))).toBe(true);
    expect(await status(fx.repo.path)).toBe("");
  });

  it("shares a file that another node can run after the first node's worktree is gone", async () => {
    addChild("t-build", "build");
    addChild("t-other", "build");
    const folder = await turn("t-build");
    const shared = join(fx.repo.path, ".pi/canopy/shared", shortThreadId(fx.headId));
    const script = join(shared, "where.sh");
    writeFileSync(script, "#!/bin/sh\npwd -P\n", { mode: 0o755 });
    expect(await status(fx.repo.path)).toBe("");
    const removed = await removeWorktree({ repoPath: fx.repo.path, path: folder });
    expect(removed).toEqual({ kind: "ok", removed: true });

    const other = await turn("t-other");
    expect(execFileSync(script, { cwd: other, encoding: "utf8" }).trim()).toBe(other);
    const sessionId = fx.records.getThread("t-other")?.sessionId ?? null;
    if (sessionId === null) throw new Error("no session");
    const prompt = fx.fake.store.sessions.get(sessionId)?.systemPrompt;
    expect(prompt).toContain(`another node needs in \`${shared}\``);
    expect(prompt).toContain("commit a file that must outlive the tree");
    expect(prompt).toContain("as an argument, or use the current folder");
  });

  it("is made again when the finished tree reopens", async () => {
    fx.records.updateThread({ id: fx.headId, patch: { mode: "discuss" } });
    fx.records.updateTree({ id: fx.headId, patch: { buildChoice: "project_folder" } });
    addChild("t-build", "build");
    const name = shortThreadId(fx.headId);
    const places = ["tmp", "shared"].map((area) => join(fx.repo.path, ".pi/canopy", area, name));
    const made = () => places.map((place) => existsSync(place));
    await turn(fx.headId);
    const before = await turn("t-build");
    expect(made()).toEqual([true, true]);

    const { records, registry, log } = fx;
    const cleanup = createWorktreeCleanup({
      records,
      worktrees: fx.worktreeRecords,
      registry,
      log,
      now: () => fx.clock.now,
    });
    const move = (lifecycle: "completed" | "active") => {
      for (const id of ["t-build", fx.headId]) records.updateThread({ id, patch: { lifecycle } });
    };
    move("completed");
    await cleanup.settle("t-build");
    await cleanup.settle(fx.headId);
    cleanup.stop();
    expect(made()).toEqual([false, false]);
    expect(existsSync(before)).toBe(false);

    move("active");
    await turn(fx.headId);
    const after = await turn("t-build");
    expect(made()).toEqual([true, true]);
    expect(existsSync(join(after, ".pi/canopy/tmp"))).toBe(true);
  });

  it("does not stop a session when it cannot be made", async () => {
    addChild("t-build", "build");
    const folder = await turn("t-build");
    rmSync(join(folder, ".pi/canopy"), { recursive: true });
    writeFileSync(join(folder, ".pi/canopy"), "mine");
    await turn("t-build");
    expect(readFileSync(join(folder, ".pi/canopy"), "utf8")).toBe("mine");
  });
});

describe("the guard of a session", () => {
  /** What the harness was last told the node's calls may touch. */
  const guardOf = (id: string, fake = fx.fake) => {
    const sessionId = fx.records.getThread(id)?.sessionId ?? null;
    return sessionId === null ? undefined : fake.store.sessions.get(sessionId)?.guard;
  };
  const own = (id: string, kind: "build" | "edit") => {
    const record = fx.worktreeRecords.get({ threadId: id, kind });
    return {
      folder: record?.path,
      writes: true,
      git: { branch: record?.branch, baseBranch: "main" },
      scratch: { checkout: record?.path },
      shared: shared(fx.headId),
    };
  };
  const shared = (treeId: string) => ({
    checkout: fx.repo.path,
    name: shortThreadId(treeId),
  });
  const headFolder = () => fx.records.getThread(fx.headId)?.worktreePath;

  it("lets a node write in its own worktree, on its branch, also after a restart", async () => {
    addChild("t-build", "build");
    await fx.nodes.sessions.ensureSession(fx.headId);
    await fx.nodes.sessions.ensureSession("t-build");
    expect(own("t-build", "edit").git.branch).toEqual(expect.any(String));
    expect(guardOf(fx.headId)).toEqual(own(fx.headId, "build"));
    expect(guardOf("t-build")).toEqual(own("t-build", "edit"));

    const after = await fx.restart();
    await after.nodes.sessions.ensureSession("t-build");
    expect(after.attached.mock.lastCall?.[0].guard).toEqual(own("t-build", "edit"));
  });

  it("keeps a new head from writing in the project folder until the user chose where to build", async () => {
    const head = await fx.nodes.sessions.startHead({
      id: "t-new",
      title: "New",
      harness: "pi",
      repo: { path: fx.repo.path, baseBranch: "main", baseSha: fx.baseSha },
      mode: "discuss",
    });
    if (!head.ok) throw new Error(head.error.message);
    expect(fx.fake.store.sessions.get(head.value.sessionId)?.guard).toEqual({
      folder: fx.repo.path,
      writes: false,
      writeRefusal: expect.stringContaining("propose_build"),
      shared: shared("t-new"),
    });
  });

  it("only lets a child read in its parent's folder, and a fork too", async () => {
    addChild("t-talk", "discuss");
    await fx.nodes.sessions.ensureSession("t-talk");
    const reads = {
      folder: headFolder(),
      writes: false,
      writeRefusal: "Call `start_editing` first",
      shared: shared(fx.headId),
    };
    expect(guardOf("t-talk")).toEqual(reads);
    const fork = await fx.nodes.sessions.forkSession({
      source: fx.headId,
      node: { threadId: "t-fork", role: "discuss", isHead: false },
      cwd: headFolder() ?? "",
    });
    if (!fork.ok) throw new Error(fork.error.message);
    expect(fx.fake.store.sessions.get(fork.value.sessionId)?.guard).toEqual(reads);
  });

  it("limits no node's steps", async () => {
    addChild("t-build", "build");
    addChild("t-talk", "discuss");
    for (const id of [fx.headId, "t-build", "t-talk"]) await fx.nodes.sessions.ensureSession(id);
    expect(guardOf(fx.headId)?.maxSteps).toBeUndefined();
    expect(guardOf("t-build")?.maxSteps).toBeUndefined();
    expect(guardOf("t-talk")?.maxSteps).toBeUndefined();
  });

  it("follows a node into its own worktree", async () => {
    addChild("t-talk", "discuss");
    fx.records.updateThread({ id: "t-talk", patch: { lifecycle: "active" } });
    await fx.nodes.sessions.ensureSession("t-talk");
    expect(guardOf("t-talk")).toMatchObject({ writes: false });
    expect(await fx.nodes.editing.moveNow("t-talk")).toEqual({ ok: true, value: undefined });
    expect(guardOf("t-talk")).toEqual(own("t-talk", "edit"));
    expect(guardOf("t-talk")?.folder).not.toBe(headFolder());
  });
});
