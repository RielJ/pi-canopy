/** Sending, stopping and starting over HTTP, on a real git repo and the fake harness. */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Harness } from "@/features/harness/port/harness";
import {
  createRouteFixture,
  errorOf,
  eventually,
  HOLD,
  report,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";

const PNG = { mimeType: "image/png", data: "aGk=" };
const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

let fx: RouteFixture;
afterEach(() => fx.close());

const send = (id: string, body: Record<string, unknown>) =>
  fx.write("POST", `/threads/${id}/messages`, body);
const start = (id: string) => fx.write("POST", `/threads/${id}/start`);
const activity = async (id: string) => {
  const found = await fx.fake.activity({ sessionId: fx.session(id).sessionId });
  return found.ok ? found.value.kind : "unknown";
};

describe("send a message", () => {
  it("delivers text and images to an idle node, once per requestId", async () => {
    fx = await createRouteFixture();
    const body = { requestId: "same", text: "Look", images: [PNG] };
    const [first, second] = await Promise.all([send(fx.headId, body), send(fx.headId, body)]);
    const third = await send(fx.headId, body);
    expect([first.status, second.status, third.status]).toEqual([200, 200, 200]);
    expect(fx.messages(fx.headId)).toEqual(["Look", "image"]);
    expect(fx.thread(fx.headId).messageCount).toBe(1);
  });

  it("leaves a done node done when the message was a slash command", async () => {
    fx = await createRouteFixture();
    fx.fake.store.commands.add("plan-stop");
    await send(fx.headId, { text: "one" });
    await eventually(async () => expect(await activity(fx.headId)).toBe("idle"));
    fx.records.updateThread({ id: fx.headId, patch: { lifecycle: "completed" } });
    expect((await send(fx.headId, { text: "/plan-stop all" })).status).toBe(200);
    expect(fx.thread(fx.headId)).toMatchObject({ lifecycle: "completed", messageCount: 1 });
    expect(fx.messages(fx.headId)).toEqual(["one"]);
  });

  it("joins a running turn by default, and interrupts it when asked", async () => {
    fx = await createRouteFixture();
    const deliver = vi.spyOn(fx.fake, "deliver");
    fx.fake.script([turn(HOLD), turn(HOLD)]);
    await send(fx.headId, { text: "one" });
    await send(fx.headId, { text: "two" });
    await send(fx.headId, { text: "three", whenBusy: "interrupt" });
    expect(deliver.mock.calls.map(([delivery]) => delivery.whenBusy)).toEqual([
      "steer",
      "steer",
      "interrupt",
    ]);
    await eventually(() => expect(fx.messages(fx.headId)).toContain("three"));
  });

  it("starts a draft with its brief before the message", async () => {
    fx = await createRouteFixture();
    fx.child("a");
    fx.fake.script([turn(HOLD)]);
    expect((await send("a", { text: "Also this", whenBusy: "interrupt" })).status).toBe(200);
    fx.fake.release({ sessionId: fx.session("a").sessionId });
    await eventually(() => expect(fx.messages("a").slice(0, 2)).toEqual(["Do a.", "Also this"]));
    expect(fx.thread("a").lifecycle).toBe("active");
  });

  it("starts a draft that waits only when the user says so", async () => {
    fx = await createRouteFixture();
    fx.child("a");
    fx.child("b", { dependsOn: ["a"] });
    const refused = await send("b", { text: "Go" });
    expect(refused.status).toBe(409);
    expect(errorOf(refused.json)).toMatchObject({
      code: "waiting_on_sibling",
      message: 'This node waits for "a".',
    });
    expect(fx.thread("b").lifecycle).toBe("draft");

    fx.fake.script([turn(HOLD)]);
    expect((await send("b", { text: "Go", startAnyway: true })).status).toBe(200);
    expect(fx.thread("b").lifecycle).toBe("active");
  });

  it("makes a done child active again, and lands its new work after a new report", async () => {
    fx = await createRouteFixture();
    fx.child("a");
    fx.fake.script([turn(report)]);
    await start("a");
    await eventually(() => expect(fx.thread("a").lifecycle).toBe("completed"));
    // The head's turn on the report comes first, so it does not take the script below.
    await eventually(() => expect(fx.messages(fx.headId)).toHaveLength(1));

    fx.fake.script([turn(HOLD, report)]);
    expect((await send("a", { text: "One more file" })).status).toBe(200);
    expect(fx.thread("a")).toMatchObject({ lifecycle: "active", reportedAt: null });
    const { worktreePath } = fx.thread("a");
    if (worktreePath === null) throw new Error("a has no worktree");
    await writeFile(join(worktreePath, "more.txt"), "more\n");
    fx.fake.release({ sessionId: fx.session("a").sessionId });
    await eventually(() => expect(fx.thread("a").lifecycle).toBe("completed"));
    // This head has no branch, so the work of a done child stays on the child's own.
    expect(fx.repo.git("log", "--all", "--name-only")).toContain("more.txt");
    await eventually(() =>
      expect(fx.messages(fx.headId).at(-1)).toContain('"a" (a) is done. Its work is on branch'),
    );
  });

  it("leaves a done child done when the message does not reach it", async () => {
    fx = await createRouteFixture();
    fx.child("a", { lifecycle: "completed" });
    const harness: Harness = fx.fake;
    vi.spyOn(harness, "start").mockResolvedValue({
      ok: false,
      error: { kind: "unavailable", reason: "Pi is gone.", fixHint: "Install it." },
    });
    const body = { requestId: "again", text: "Hi" };
    const failed = await send("a", body);
    expect(failed.status).toBe(503);
    expect(errorOf(failed.json)).toMatchObject({
      code: "harness_unavailable",
      message: "Pi is gone. Install it.",
    });
    expect(fx.thread("a").lifecycle).toBe("completed");
    vi.restoreAllMocks();
    fx.fake.script([turn(HOLD)]);
    expect((await send("a", body)).status).toBe(200);
    expect(fx.messages("a")).toEqual(["Hi"]);
  });

  it("refuses a dropped, an archived and a closed node, and an unknown id", async () => {
    fx = await createRouteFixture();
    fx.child("dropped", { lifecycle: "dropped" });
    fx.child("archived", { lifecycle: "active" });
    fx.records.updateThread({ id: "archived", patch: { archived: true } });
    expect((await send("dropped", { text: "x" })).status).toBe(409);
    const archived = await send("archived", { text: "x" });
    expect(errorOf(archived.json).message).toContain("Unarchive");
    expect((await send("nope", { text: "x" })).status).toBe(404);
    fx.records.updateTree({
      id: fx.headId,
      patch: { closed: { outcome: "done", reason: null, at: 1 } },
    });
    const closed = await send(fx.headId, { text: "x" });
    expect([closed.status, errorOf(closed.json).message]).toEqual([
      409,
      "This tree is closed. Reopen it first.",
    ]);
  });

  it("reaches a node that waits for an answer and keeps its question open", async () => {
    fx = await createRouteFixture();
    const ask = {
      kind: "toolCall" as const,
      name: "ask_user",
      toolKind: "other" as const,
      paths: [],
      args: { question: "What name?" },
      output: "",
    };
    fx.fake.script([turn(ask)]);
    await send(fx.headId, { text: "Plan it" });
    const { waits } = fx.nodes;
    await eventually(() => expect(waits.isParked(fx.headId)).toBe(true));
    expect((await send(fx.headId, { text: "By the way" })).status).toBe(200);
    // After canopy's note about the open question.
    expect(fx.messages(fx.headId).at(-1)).toMatch(
      /^\[canopy\][\s\S]*What name\?[\s\S]*\n\nBy the way$/,
    );
    expect(waits.isParked(fx.headId)).toBe(true);
  });

  it("waits for a move to finish and lands in the new session", async () => {
    fx = await createRouteFixture();
    fx.child("a", { mode: "discuss" });
    const editing = {
      kind: "toolCall" as const,
      name: "start_editing",
      toolKind: "other" as const,
      paths: [],
      args: {},
      output: "",
    };
    fx.fake.script([turn(editing, HOLD), turn(HOLD)]);
    await start("a");
    await eventually(() => expect(fx.thread("a").worktreePath).not.toBeNull());
    await pause();
    const old = fx.session("a").sessionId;
    const { fork } = fx.fake.capabilities;
    if (!fork.on) throw new Error("no fork");
    let copying = () => {};
    const copies = new Promise<void>((resolve) => (copying = resolve));
    let go = () => {};
    const gate = new Promise<void>((resolve) => (go = resolve));
    const original = fork.fork;
    vi.spyOn(fork, "fork").mockImplementation(async (args) => {
      copying();
      await gate;
      return original(args);
    });
    fx.fake.release({ sessionId: old });
    await copies;
    const sent = send("a", { text: "While you move" });
    await pause();
    go();
    expect((await sent).status).toBe(200);
    const moved = fx.session("a");
    expect(moved.sessionId).not.toBe(old);
    fx.fake.release({ sessionId: moved.sessionId });
    await eventually(() => expect(fx.messages("a")).toContain("While you move"));
    expect(JSON.stringify(fx.fake.store.sessions.get(old)?.entries)).not.toContain("While you");
  });
});

describe("abort", () => {
  it("stops the turn, is fine on an idle node, and does not stop a later turn when repeated", async () => {
    fx = await createRouteFixture();
    const abort = (requestId: string) =>
      fx.write("POST", `/threads/${fx.headId}/abort`, { requestId });
    expect((await abort("idle")).status).toBe(200);
    fx.fake.script([turn(HOLD), turn(HOLD)]);
    await send(fx.headId, { text: "one" });
    expect((await abort("x")).status).toBe(200);
    await eventually(async () => expect(await activity(fx.headId)).toBe("idle"));
    await send(fx.headId, { text: "two" });
    expect((await abort("x")).status).toBe(200);
    expect(await activity(fx.headId)).toBe("running");
    expect((await fx.write("POST", "/threads/nope/abort")).status).toBe(404);
  });
});

describe("start a draft", () => {
  it("starts one outside the wave, and refuses one that waits or runs", async () => {
    fx = await createRouteFixture();
    for (let n = 0; n < 6; n += 1) fx.child(`busy${n}`, { lifecycle: "active", brief: null });
    fx.child("a");
    fx.child("b", { dependsOn: ["a"] });
    fx.fake.script([turn(HOLD)]);
    expect(errorOf((await start("b")).json).code).toBe("waiting_on_sibling");
    expect((await start("a")).status).toBe(200);
    await eventually(() => expect(fx.messages("a")).toEqual(["Do a."]));
    expect((await start("a")).status).toBe(409);
  });
});

describe("turn end", () => {
  it("counts what is in the worktree as the node's own work", async () => {
    let at = Date.now();
    fx = await createRouteFixture({ now: () => at });
    fx.child("a");
    fx.fake.script([turn(HOLD)]);
    await start("a");
    await eventually(() => expect(fx.messages("a")).toHaveLength(1));
    const touched = () =>
      fx.lifecycle.worktrees.recordOf({ threadId: "a", kind: "edit" })?.touchedAt;
    const before = touched();
    at += 5_000;
    fx.fake.release({ sessionId: fx.session("a").sessionId });
    await eventually(() => expect(touched()).toBe(at));
    expect(before).toBeLessThan(at);
  });
});
