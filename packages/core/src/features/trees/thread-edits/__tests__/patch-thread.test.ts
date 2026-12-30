/** Changing a node over HTTP, on a real git repo and the fake harness. */
import { existsSync } from "node:fs";
import { ThreadResponseSchema } from "@pi-canopy/shared/threads/thread-routes";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createBuildFixture,
  createRouteFixture,
  errorOf,
  eventually,
  HOLD,
  report,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";

const BIG = { provider: "fake", id: "big" };
const SMALL = { provider: "fake", id: "small" };

let fx: RouteFixture;
afterEach(() => fx.close());

const patch = (id: string, body: Record<string, unknown>) =>
  fx.write("PATCH", `/threads/${id}`, body);
const send = (id: string, text: string) => fx.write("POST", `/threads/${id}/messages`, { text });
const start = (id: string) => fx.write("POST", `/threads/${id}/start`);

/** A started child whose first turn is held. */
async function running(id: string, fields: Parameters<RouteFixture["child"]>[1] = {}) {
  fx.child(id, fields);
  fx.fake.script([turn(HOLD)]);
  expect((await start(id)).status).toBe(200);
  await eventually(() => expect(fx.messages(id)).toHaveLength(1));
}

describe("title and tags", () => {
  it("renames the head and its tree, and answers with the row", async () => {
    fx = await createRouteFixture();
    const done = await patch(fx.headId, { title: "New name", tags: ["api"] });
    expect(done.status).toBe(200);
    expect(ThreadResponseSchema.parse(done.json).thread).toMatchObject({
      id: fx.headId,
      title: "New name",
    });
    expect(fx.thread(fx.headId).tags).toEqual(["api"]);
    expect(fx.records.getTree(fx.headId)?.title).toBe("New name");
  });

  it("answers a repeated request without writing again", async () => {
    fx = await createRouteFixture();
    await patch(fx.headId, { requestId: "same", title: "One" });
    await patch(fx.headId, { title: "Two" });
    expect((await patch(fx.headId, { requestId: "same", title: "One" })).status).toBe(200);
    expect(fx.thread(fx.headId).title).toBe("Two");
  });

  it("writes nothing when one field is refused", async () => {
    fx = await createRouteFixture();
    await running("a");
    const refused = await patch("a", { title: "Renamed", tags: ["x"], mode: "discuss" });
    expect(refused.status).toBe(409);
    expect(fx.thread("a")).toMatchObject({ title: "a", tags: [], mode: "build" });
    expect((await patch("nope", { title: "x" })).status).toBe(404);
  });
});

describe("dependsOn", () => {
  it("takes siblings of a draft, and refuses cycles, strangers and started nodes", async () => {
    fx = await createRouteFixture();
    await running("first");
    fx.child("a", { dependsOn: ["first"] });
    fx.child("b", { dependsOn: ["first"] });
    expect((await patch("b", { dependsOn: ["first", "a"] })).status).toBe(200);
    expect(fx.thread("b").dependsOn).toEqual(["first", "a"]);

    const cycle = await patch("a", { dependsOn: ["b"] });
    expect([cycle.status, errorOf(cycle.json).code]).toEqual([400, "cycle"]);
    const unknown = await patch("a", { dependsOn: ["nope"] });
    expect([unknown.status, errorOf(unknown.json).code]).toEqual([400, "bad_request"]);
    // Free now, so it starts.
    expect((await patch("a", { dependsOn: [] })).status).toBe(200);
    await eventually(() => expect(fx.thread("a").lifecycle).toBe("active"));
    expect((await patch("a", { dependsOn: ["first"] })).status).toBe(409);
  });
});

describe("place", () => {
  it("moves a draft once per request, and refuses a node that started", async () => {
    fx = await createRouteFixture();
    await running("first");
    await running("second");
    fx.child("a", { afterId: "first", dependsOn: ["first"] });
    const place = (id: string, body: Record<string, unknown>) =>
      fx.write("POST", `/threads/${id}/place`, body);
    const toSecond = { requestId: "same", to: { afterId: "second" } };
    expect((await place("a", toSecond)).status).toBe(200);
    expect(fx.thread("a")).toMatchObject({ afterId: "second", dependsOn: ["second"] });
    expect((await place("a", { to: { afterId: "first" } })).status).toBe(200);
    expect((await place("a", toSecond)).status).toBe(200);
    expect(fx.thread("a").afterId).toBe("first");
    expect((await place("second", { to: { beforeId: "a" } })).status).toBe(409);
  });
});

describe("mode", () => {
  it("changes a draft in place", async () => {
    fx = await createRouteFixture();
    fx.child("a", { owns: ["src/**"] });
    expect((await patch("a", { mode: "discuss" })).status).toBe(200);
    expect(fx.thread("a")).toMatchObject({ mode: "discuss", role: "discuss", owns: [] });
  });

  it("moves an idle discuss child into its own worktree", async () => {
    fx = await createRouteFixture();
    await running("a", { mode: "discuss", role: "discuss" });
    fx.fake.release({ sessionId: fx.session("a").sessionId });
    await eventually(async () => {
      const found = await fx.fake.activity({ sessionId: fx.session("a").sessionId });
      expect(found).toMatchObject({ value: { kind: "idle" } });
    });
    expect((await patch("a", { mode: "build" })).status).toBe(200);
    await eventually(() => expect(fx.thread("a")).toMatchObject({ mode: "build", role: "build" }));
    expect(fx.thread("a").worktreePath).not.toBeNull();
  });

  it("refuses to take a build head back to discuss", async () => {
    fx = await createBuildFixture();
    expect((await patch(fx.headId, { mode: "discuss" })).status).toBe(409);
  });
});

describe("settings", () => {
  it("sets a new model and thinking level on the live session, and null clears a field", async () => {
    fx = await createRouteFixture();
    await running("a");
    const settings = { model: BIG, thinkingLevel: "high", autoComplete: true };
    expect((await patch("a", { settings })).status).toBe(200);
    expect(fx.session("a")).toMatchObject({ model: BIG, thinking: "high" });
    expect((await patch("a", { settings: { autoComplete: null } })).status).toBe(200);
    expect(fx.thread("a").runSettings).toEqual({ model: BIG, thinkingLevel: "high" });
  });

  it("starts a node with its settings, and the head's where it has none", async () => {
    fx = await createRouteFixture({ root: { settings: { model: SMALL, thinkingLevel: "low" } } });
    expect(fx.session(fx.headId)).toMatchObject({ model: SMALL, thinking: "low" });
    fx.child("a");
    await patch("a", { settings: { model: BIG, extraInstructions: "Speak Dutch." } });
    fx.fake.script([turn(HOLD)]);
    await start("a");
    await eventually(() => expect(fx.session("a")).toMatchObject({ model: BIG, thinking: "low" }));
    expect(fx.session("a").systemPrompt).toContain("Speak Dutch.");
  });

  it("reaches a session that is still opening", async () => {
    fx = await createRouteFixture();
    fx.child("a");
    fx.fake.script([turn(HOLD)]);
    await start("a");
    expect((await patch("a", { settings: { model: BIG } })).status).toBe(200);
    await eventually(() => expect(fx.session("a").model).toEqual(BIG));
  });

  it("keeps settings the harness refuses, and fails the next message with the reason", async () => {
    fx = await createRouteFixture();
    await running("a");
    const { setModel } = fx.fake.capabilities;
    if (!setModel.on) throw new Error("the fake sets models");
    const refuse = vi.spyOn(setModel, "setModel").mockRejectedValue(new Error("No key for it."));
    expect((await patch("a", { settings: { model: BIG } })).status).toBe(200);
    expect(fx.thread("a").runSettings.model).toEqual(BIG);

    const before = fx.messages("a").length;
    const refused = await send("a", "More");
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.json)).toContain("No key for it.");
    expect(fx.messages("a")).toHaveLength(before);

    refuse.mockRestore();
    expect((await send("a", "More")).status).toBe(200);
    expect(fx.session("a").model).toEqual(BIG);
  });

  it("gives a child the head's new model at its next turn, and only once", async () => {
    fx = await createRouteFixture({ root: { settings: { model: SMALL } } });
    await running("a");
    expect(fx.session("a").model).toEqual(SMALL);
    const { setModel } = fx.fake.capabilities;
    if (!setModel.on) throw new Error("the fake sets models");
    const set = vi.spyOn(setModel, "setModel");
    expect((await patch(fx.headId, { settings: { model: BIG } })).status).toBe(200);
    expect(fx.session("a").model).toEqual(SMALL);
    expect((await send("a", "More")).status).toBe(200);
    expect(fx.session("a").model).toEqual(BIG);
    expect((await send("a", "And more")).status).toBe(200);
    // The head and the child, once each.
    expect(set).toHaveBeenCalledTimes(2);
  });

  it("gives a done node its new model when a message makes it active again", async () => {
    fx = await createRouteFixture();
    fx.child("a");
    fx.fake.script([turn(report)]);
    await start("a");
    await eventually(() => expect(fx.thread("a").lifecycle).toBe("completed"));
    await eventually(() => expect(fx.messages(fx.headId)).toHaveLength(1));
    expect((await patch("a", { settings: { model: BIG } })).status).toBe(200);
    expect(fx.session("a").model).not.toEqual(BIG);
    fx.fake.script([turn(HOLD)]);
    expect((await send("a", "More")).status).toBe(200);
    expect(fx.session("a").model).toEqual(BIG);
  });
});

describe("archived", () => {
  it("stops the run, and canopy sends nothing until it is unarchived", async () => {
    fx = await createRouteFixture();
    await running("a");
    const stop = vi.spyOn(fx.fake, "abort");
    expect((await patch("a", { archived: true })).status).toBe(200);
    expect(stop).toHaveBeenCalledOnce();
    expect(fx.thread("a").archived).toBe(true);

    fx.nodes.outbox.post({ key: "test", threadId: "a", text: "Hello" });
    await fx.nodes.outbox.flush(fx.headId);
    expect(fx.messages("a")).not.toContain("Hello");

    expect((await patch("a", { archived: false })).status).toBe(200);
    expect(fx.thread("a")).toMatchObject({ archived: false, lifecycle: "active" });
    await fx.nodes.outbox.flush(fx.headId);
    await eventually(() => expect(fx.messages("a").join()).toContain("Hello"));
    // Cleanup may have removed the folder while the node was archived; the message brings it back.
    expect(existsSync(fx.thread("a").worktreePath ?? "")).toBe(true);
  });

  it("does not start an archived draft", async () => {
    fx = await createRouteFixture();
    fx.child("a");
    await patch("a", { archived: true });
    fx.child("b");
    await patch("b", { dependsOn: [] });
    await eventually(() => expect(fx.thread("b").lifecycle).toBe("active"));
    expect(fx.thread("a").lifecycle).toBe("draft");
  });
});
