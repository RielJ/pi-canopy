/** A discuss child moves into a worktree of its own, over a real git repo and the fake harness. */
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import type { ScriptedStep, ScriptedTurn } from "@/features/harness/port/contract-fixture";
import type { ThreadRecord } from "../../records/thread-records";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";

const turn = (...steps: ScriptedStep[]): ScriptedTurn => ({ steps, usage: null });
const HOLD: ScriptedStep = { kind: "hold" };
const call = (name: string, args = {}): ScriptedStep => ({
  kind: "toolCall",
  name,
  toolKind: "other",
  paths: [],
  args,
  output: "",
});
const pause = () => new Promise((resolve) => setTimeout(resolve, 50));
const eventually = (check: () => void) => vi.waitFor(check, { timeout: 5000 });

let fx: NodeFixture;
afterEach(() => fx.close());

function child(): ThreadRecord {
  const found = fx.records.listThreads({ treeId: fx.headId }).find((each) => each.title === "a");
  if (found === undefined) throw new Error("no child a");
  return found;
}
const messages = () => messagesTo(fx, child().id);

function session() {
  const { sessionId } = child();
  const record = sessionId === null ? undefined : fx.fake.store.sessions.get(sessionId);
  if (sessionId === null || record === undefined) throw new Error("a has no session");
  return { sessionId, cwd: record.cwd, systemPrompt: record.systemPrompt };
}

/** A discuss child, or a lead that only reads, whose first turn plays `steps`. */
async function boot(first: ScriptedTurn[], harness?: FakeHarness, lead = false): Promise<void> {
  fx = await createNodeFixture(harness);
  fx.fake.script(first);
  await callTool(fx, {
    threadId: fx.headId,
    name: "propose_children",
    callId: "propose",
    input: { children: [{ title: "a", brief: "Do a.", mode: "discuss", lead }] },
  });
  await eventually(() => expect(messages()).toHaveLength(1));
}

describe("start_editing", () => {
  it("moves the node when its turn ends, and its work lands above it", async () => {
    await boot([turn(call("start_editing"), HOLD), turn(HOLD)]);
    await eventually(() => expect(child().worktreePath).not.toBeNull());
    await pause();
    const before = session();
    expect(child().role).toBe("discuss");
    expect(before.systemPrompt).not.toContain("temporary files");

    fx.fake.release({ sessionId: before.sessionId });
    await eventually(() => expect(messages()).toHaveLength(2));
    const { worktreePath, role, mode } = child();
    if (worktreePath === null) throw new Error("no worktree");
    expect([role, mode]).toEqual(["build", "build"]);
    expect(session().sessionId).not.toBe(before.sessionId);
    expect(session().cwd).toBe(worktreePath);
    expect(session().systemPrompt).toContain("You build.");
    expect(session().systemPrompt).toContain(join(worktreePath, ".pi/canopy/tmp"));
    expect(messages()[1]).toContain(`You are now in your own worktree \`${worktreePath}\``);

    await writeFile(join(worktreePath, "a.txt"), "a\n");
    await callTool(fx, {
      threadId: child().id,
      name: "report",
      callId: "r",
      input: { result: "done", text: "Done." },
    });
    fx.fake.release({ sessionId: session().sessionId });
    await eventually(() => expect(child().lifecycle).toBe("completed"));
    const head = fx.records.getThread(fx.headId)?.worktreePath ?? "";
    expect(existsSync(join(head, "a.txt"))).toBe(true);
  });

  it("moves a lead below the head, which stays a lead and lands its children's work", async () => {
    await boot([turn(call("start_editing"), HOLD), turn(HOLD), turn(HOLD)], undefined, true);
    await eventually(() => expect(child().worktreePath).not.toBeNull());
    await pause();
    expect(child()).toMatchObject({ role: "lead", mode: "discuss" });
    expect(session().systemPrompt).toContain("call `start_editing`");
    fx.fake.release({ sessionId: session().sessionId });
    await eventually(() => expect(messages()).toHaveLength(2));
    const { worktreePath } = child();
    if (worktreePath === null) throw new Error("no worktree");
    expect(child()).toMatchObject({ role: "lead", mode: "build" });
    expect(session().cwd).toBe(worktreePath);
    expect(session().systemPrompt).toContain("You lead.");
    expect(session().systemPrompt).not.toContain("call `start_editing`");

    await callTool(fx, {
      threadId: child().id,
      name: "propose_children",
      callId: "split",
      input: { children: [{ title: "b", brief: "Do b.", mode: "build" }] },
    });
    const below = () =>
      fx.records.listThreads({ treeId: fx.headId }).find(({ title }) => title === "b");
    await eventually(() => expect(messagesTo(fx, below()?.id ?? "")).toHaveLength(1));
    const b = below();
    if (b?.worktreePath == null || b.sessionId === null) throw new Error("b did not start");
    await writeFile(join(b.worktreePath, "b.txt"), "b\n");
    await callTool(fx, {
      threadId: b.id,
      name: "report",
      callId: "rb",
      input: { result: "done", text: "Done." },
    });
    fx.fake.release({ sessionId: b.sessionId });
    await eventually(() => expect(below()?.lifecycle).toBe("completed"));
    const head = fx.records.getThread(fx.headId)?.worktreePath ?? "";
    expect(existsSync(join(worktreePath, "b.txt"))).toBe(true);
    expect(existsSync(join(head, "b.txt"))).toBe(false);
  });

  it("moves a quiet lead below the head when the user asks for it", async () => {
    await boot([turn()], undefined, true);
    await pause();
    expect(await fx.nodes.editing.moveNow(child().id)).toEqual({ ok: true, value: undefined });
    expect(child()).toMatchObject({ role: "lead", mode: "build" });
    expect(session().cwd).toBe(child().worktreePath);
  });

  it("moves a node with an open question without waking it, before the answer", async () => {
    await boot([turn(call("ask_user", { question: "Which?" }), call("start_editing")), turn(HOLD)]);
    await eventually(() => expect(child().mode).toBe("build"));
    await pause();
    expect(messages()).toHaveLength(1);
    const [asked] = fx.nodes.waits.questionsToUser(child().id);
    if (asked === undefined) throw new Error("no open question");

    await fx.nodes.answers.answer({
      cardId: asked.id,
      answer: { kind: "text", text: "This one." },
    });
    await eventually(() => expect(messages()).toHaveLength(2));
    const { worktreePath } = child();
    if (worktreePath === null) throw new Error("no worktree");
    expect(session().cwd).toBe(worktreePath);
    expect(messages()[1]).toContain(worktreePath);
    expect(messages()[1]).toContain("This one.");
  });

  it("does not settle a node that reported while its move waits", async () => {
    await boot([
      turn(call("start_editing"), call("report", { result: "done", text: "Will edit." })),
      turn(HOLD),
    ]);
    await eventually(() => expect(messages()).toHaveLength(2));
    expect(child()).toMatchObject({ lifecycle: "active", role: "build" });
  });

  it("finishes after a restart a move that stopped once the worktree was cut", async () => {
    await boot([turn(call("start_editing"), HOLD), turn(HOLD)]);
    await eventually(() => expect(child().worktreePath).not.toBeNull());
    await pause();
    const cut = child().worktreePath;
    const old = session().sessionId;
    await fx.nodes.stop();
    expect(child().role).toBe("discuss");

    const after = await fx.restart();
    after.nodes.start();
    await eventually(() => expect(messages()).toHaveLength(2));
    expect(child()).toMatchObject({ role: "build", worktreePath: cut });
    expect(session().sessionId).not.toBe(old);
    expect(session().cwd).toBe(cut);
  });

  it("moves a node whose process stopped before its turn ended", async () => {
    await boot([turn(call("start_editing"), HOLD), turn(HOLD)]);
    await eventually(() => expect(child().worktreePath).not.toBeNull());
    await pause();
    const old = session().sessionId;
    await fx.fake.cut({ sessionId: old, by: "process" });
    await eventually(() => expect(messages()).toHaveLength(2));
    expect(messages()[1]).toContain("You are now in your own worktree");
    expect(child().role).toBe("build");
    expect(session().sessionId).not.toBe(old);
  });

  it("does not restart a node the user stopped", async () => {
    await boot([turn(call("start_editing"), HOLD)]);
    await eventually(() => expect(child().worktreePath).not.toBeNull());
    await pause();
    await fx.nodes.sessions.stopRun(child().id);
    await pause();
    expect(messages()).toHaveLength(1);
    expect(child().role).toBe("discuss");
  });

  it("tells the node when git gives it no worktree", async () => {
    await boot([turn(HOLD), turn(HOLD)]);
    const { ensure } = fx.worktrees;
    vi.spyOn(fx.worktrees, "ensure").mockImplementation(async (input) =>
      input.kind === "edit" ? { kind: "failed", message: "disk full" } : ensure(input),
    );
    await callTool(fx, { threadId: child().id, name: "start_editing", callId: "s", input: {} });
    fx.fake.release({ sessionId: session().sessionId });
    await eventually(() => expect(messages()).toHaveLength(2));
    expect(messages()[1]).toContain("disk full");
    expect(child().role).toBe("discuss");
  });

  it("refuses on a harness that cannot fork", async () => {
    await boot([turn(HOLD)], new FakeHarness({ off: { fork: "No forks here." } }));
    const result = await callTool(fx, {
      threadId: child().id,
      name: "start_editing",
      callId: "s",
      input: {},
    });
    expect(result).toMatchObject({ kind: "error" });
    expect(child().worktreePath).toBeNull();
  });
});
