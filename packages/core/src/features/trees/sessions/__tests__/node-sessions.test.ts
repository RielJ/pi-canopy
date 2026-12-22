/** Where a node's session runs, which prompt and tools it gets, and how it is attached again. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ThreadRole } from "../../roles/roles";
import { toolNamesFor } from "../../tools/tool-list";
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
