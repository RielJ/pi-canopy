/** The user sends a discuss node to build, over HTTP, on a real git repo and the fake harness. */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createRouteFixture,
  errorOf,
  eventually,
  HOLD,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";

let fx: RouteFixture;
afterEach(() => fx.close());

const build = (id: string, body: Record<string, unknown> = {}) =>
  fx.write("POST", `/threads/${id}/messages`, { text: "Build it", mode: "build", ...body });
const send = (id: string, text: string) => fx.write("POST", `/threads/${id}/messages`, { text });
const idle = (id: string) =>
  eventually(async () => {
    const { sessionId } = fx.session(id);
    expect(await fx.fake.activity({ sessionId })).toMatchObject({ value: { kind: "idle" } });
  });
const starts = () => vi.spyOn(fx.fake, "deliver");

/** A discuss child that did its first turn and is idle. */
async function idleChild(id: string): Promise<void> {
  fx.child(id, { mode: "discuss", role: "discuss", brief: null, lifecycle: "active" });
  await send(id, "Look around");
  await idle(id);
}

describe("a message in build mode", () => {
  it("moves the head into its own worktree and arrives there once, in one turn", async () => {
    fx = await createRouteFixture();
    await fx.repo.write("README.md", "mine\n");
    await fx.repo.write("draft.txt", "draft\n");
    await send(fx.headId, "Plan it");
    await idle(fx.headId);
    const old = fx.session(fx.headId).sessionId;
    const deliver = starts();

    const body = { requestId: "go" };
    expect((await build(fx.headId, body)).status).toBe(200);
    expect((await build(fx.headId, body)).status).toBe(200);

    const head = fx.thread(fx.headId);
    const { worktreePath } = head;
    if (worktreePath === null) throw new Error("no worktree");
    expect(head).toMatchObject({ mode: "build", role: "lead" });
    const session = fx.session(fx.headId);
    expect(session.sessionId).not.toBe(old);
    expect(session.cwd).toBe(worktreePath);
    expect(session.systemPrompt).toContain("You lead.");
    expect(deliver).toHaveBeenCalledTimes(1);
    const messages = fx.messages(fx.headId);
    expect(messages).toHaveLength(2);
    expect(messages[1]).toContain(`your own worktree \`${worktreePath}\``);
    expect(messages[1]).toMatch(/\n\nBuild it$/);

    await idle(fx.headId);
    await send(fx.headId, "And this");
    expect(fx.messages(fx.headId)[2]).toBe("And this");

    // The user's checkout is as it was, and none of it is in the worktree.
    expect(await readFile(join(fx.repo.path, "README.md"), "utf8")).toBe("mine\n");
    expect(await readFile(join(fx.repo.path, "draft.txt"), "utf8")).toBe("draft\n");
    expect(await readFile(join(worktreePath, "README.md"), "utf8")).toBe("one\n");
    expect(existsSync(join(worktreePath, "draft.txt"))).toBe(false);
  });

  it("moves an idle child, without a turn of its own for the move", async () => {
    fx = await createRouteFixture();
    await idleChild("a");
    const deliver = starts();
    expect((await build("a")).status).toBe(200);
    expect(fx.thread("a")).toMatchObject({ mode: "build", role: "build" });
    expect(fx.session("a").cwd).toBe(fx.thread("a").worktreePath);
    expect(fx.session("a").systemPrompt).toContain("You build.");
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(fx.messages("a")[1]).toMatch(/^\[canopy\] You are now in your own worktree/);
    expect(fx.messages("a")[1]).toMatch(/\n\nBuild it$/);
  });

  it("starts a discuss draft as a build node", async () => {
    fx = await createRouteFixture();
    fx.child("a", { mode: "discuss", role: "discuss" });
    fx.fake.script([turn(HOLD)]);
    expect((await build("a")).status).toBe(200);
    expect(fx.thread("a")).toMatchObject({ mode: "build", role: "build", lifecycle: "active" });
    expect(fx.session("a").cwd).toBe(fx.thread("a").worktreePath);
  });

  it("is refused while a turn runs, and sends nothing", async () => {
    fx = await createRouteFixture();
    fx.fake.script([turn(HOLD)]);
    await send(fx.headId, "Plan it");
    const refused = await build(fx.headId);
    expect(refused.status).toBe(409);
    expect(errorOf(refused.json).message).toContain("Stop it first, or wait");
    expect(fx.thread(fx.headId)).toMatchObject({ mode: "discuss", worktreePath: null });
    expect(fx.messages(fx.headId)).toEqual(["Plan it"]);
  });

  it("is refused while background work runs", async () => {
    fx = await createRouteFixture();
    fx.fake.script([turn({ kind: "background", runId: "b", runKind: "other", label: "tests" })]);
    await send(fx.headId, "Plan it");
    await eventually(async () => {
      const { sessionId } = fx.session(fx.headId);
      expect(await fx.fake.activity({ sessionId })).toMatchObject({
        value: { kind: "background" },
      });
    });
    expect((await build(fx.headId)).status).toBe(409);
    expect(fx.thread(fx.headId).mode).toBe("discuss");
  });

  it("leaves the node in discuss when the harness cannot copy its session", async () => {
    fx = await createRouteFixture({ harness: { off: { fork: "No forks here." } } });
    const refused = await build(fx.headId);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(errorOf(refused.json).message).toContain("No forks here.");
    expect(fx.thread(fx.headId)).toMatchObject({ mode: "discuss", worktreePath: null });
    expect(fx.messages(fx.headId)).toEqual([]);
  });

  it("can be sent again after a fork that failed once the worktree was cut", async () => {
    fx = await createRouteFixture();
    const { fork } = fx.fake.capabilities;
    if (!fork.on) throw new Error("no fork");
    vi.spyOn(fork, "fork").mockResolvedValueOnce({
      ok: false,
      error: { kind: "unavailable", reason: "Disk full.", fixHint: "Free some." },
    });
    const body = { requestId: "go" };
    expect((await build(fx.headId, body)).status).toBe(503);
    expect(fx.thread(fx.headId).mode).toBe("discuss");
    expect(fx.messages(fx.headId)).toEqual([]);
    expect((await build(fx.headId, body)).status).toBe(200);
    expect(fx.thread(fx.headId).mode).toBe("build");
    expect(fx.messages(fx.headId)).toHaveLength(1);
  });

  it("tells the node about its folder when the server stopped after the move", async () => {
    fx = await createRouteFixture();
    vi.spyOn(fx.fake, "deliver").mockRejectedValueOnce(new Error("stopped"));
    const body = { requestId: "go" };
    expect((await build(fx.headId, body)).status).toBe(500);
    expect(fx.thread(fx.headId).mode).toBe("build");
    // The note alone starts no turn.
    await fx.nodes.outbox.flush(fx.headId);
    expect(fx.messages(fx.headId)).toEqual([]);
    expect(fx.nodes.outbox.isPending(fx.headId)).toBe(false);
    expect((await build(fx.headId, body)).status).toBe(200);
    expect(fx.messages(fx.headId)).toHaveLength(1);
    expect(fx.messages(fx.headId)[0]).toMatch(/^\[canopy\] You are now in[^]*\n\nBuild it$/);
  });

  it("does not take a build node back to discuss", async () => {
    fx = await createRouteFixture();
    await build(fx.headId);
    await idle(fx.headId);
    expect((await build(fx.headId, { mode: "discuss" })).status).toBe(400);
  });
});

describe("the mode of a started head", () => {
  it("goes to build without a message, and the next one says where", async () => {
    fx = await createRouteFixture();
    const done = await fx.write("PATCH", `/threads/${fx.headId}`, { mode: "build", title: "New" });
    expect(done.status).toBe(200);
    expect(fx.thread(fx.headId)).toMatchObject({ mode: "build", role: "lead", title: "New" });
    expect(fx.messages(fx.headId)).toEqual([]);
    await send(fx.headId, "Go");
    expect(fx.messages(fx.headId)).toHaveLength(1);
    expect(fx.messages(fx.headId)[0]).toMatch(/your own worktree[^]*\n\nGo$/);
  });

  it("writes nothing while the head runs", async () => {
    fx = await createRouteFixture();
    fx.fake.script([turn(HOLD)]);
    await send(fx.headId, "Plan it");
    const body = { mode: "build", title: "New" };
    expect((await fx.write("PATCH", `/threads/${fx.headId}`, body)).status).toBe(409);
    expect(fx.thread(fx.headId)).toMatchObject({ mode: "discuss", title: "Port it" });
  });
});
