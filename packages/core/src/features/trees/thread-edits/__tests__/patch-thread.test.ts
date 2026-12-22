/** Changing a node over HTTP, on a real git repo and the fake harness. */
import { existsSync } from "node:fs";
import { ThreadResponseSchema } from "@pi-canopy/shared/threads/thread-routes";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createRouteFixture,
  errorOf,
  eventually,
  HOLD,
  report,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";
import type { TreeDefaults } from "../../create/create-tree";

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

  it("refuses to change the head's", async () => {
    fx = await createRouteFixture();
    expect((await patch(fx.headId, { mode: "build" })).status).toBe(409);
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
    expect(existsSync(fx.thread("a").worktreePath ?? "")).toBe(true);
    await fx.nodes.outbox.flush(fx.headId);
    await eventually(() => expect(fx.messages("a").join()).toContain("Hello"));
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

describe("project defaults", () => {
  it("fills in the model and mode a new tree leaves out", async () => {
    const defaults = vi.fn<TreeDefaults>(async () => ({ model: BIG, mode: "build" }));
    fx = await createRouteFixture({ defaults });
    expect(defaults).toHaveBeenCalledWith(null);
    expect(fx.thread(fx.headId)).toMatchObject({ mode: "build", runSettings: { model: BIG } });
    expect(fx.session(fx.headId).model).toEqual(BIG);
    const own = await fx.write("POST", "/roots", {
      repoPath: fx.repo.path,
      title: "Own",
      settings: { model: SMALL },
    });
    expect(own.json).toMatchObject({ tree: {} });
    const other = fx.records.listThreads({}).find(({ title }) => title === "Own");
    expect(other?.runSettings.model).toEqual(SMALL);
  });
});
