/** Compacting a session and running a turn again over HTTP, on the fake harness. */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import {
  createRouteFixture,
  errorOf,
  eventually,
  HOLD,
  report,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";

let fx: RouteFixture;
afterEach(() => fx.close());

const compact = (id: string, body: Record<string, unknown> = {}) =>
  fx.write("POST", `/threads/${id}/compact`, body);
const retry = (id: string, body: Record<string, unknown> = {}) =>
  fx.write("POST", `/threads/${id}/retry`, body);
const send = (id: string, text: string) => fx.write("POST", `/threads/${id}/messages`, { text });
const compactions = (id: string) =>
  fx
    .session(id)
    .entries.filter((entry) => entry.kind === "notice" && entry.notice === "compaction");

it("compacts a session once per requestId", async () => {
  fx = await createRouteFixture();
  expect((await compact(fx.headId, { requestId: "same" })).status).toBe(200);
  expect((await compact(fx.headId, { requestId: "same" })).status).toBe(200);
  expect(compactions(fx.headId)).toHaveLength(1);
});

it("compacts once when a crash came before the reply was saved", async () => {
  fx = await createRouteFixture();
  expect((await compact(fx.headId, { requestId: "same" })).status).toBe(200);
  // What a crash right after the work leaves: the compaction, and no saved reply.
  const db = new DatabaseSync(join(fx.dir, "data", "canopy.sqlite"));
  const { changes } = db.prepare("DELETE FROM request_replays WHERE request_id = 'same'").run();
  db.close();
  expect(changes).toBe(1);
  expect((await compact(fx.headId, { requestId: "same" })).status).toBe(200);
  expect(compactions(fx.headId)).toHaveLength(1);
});

it("answers a repeated start that a crash cut off right after the node started", async () => {
  fx = await createRouteFixture();
  fx.child("a");
  // A listener runs once the start is committed; nothing after its throw runs, as in a crash.
  let crashes = 0;
  fx.records.onChange(({ id }) => {
    if (id !== "a" || crashes > 0 || fx.thread("a").lifecycle !== "active") return;
    crashes += 1;
    throw new Error("crash");
  });
  const start = (body: Record<string, unknown> = {}) => fx.write("POST", "/threads/a/start", body);
  expect((await start({ requestId: "same" })).status).toBe(500);
  expect(crashes).toBe(1);

  expect((await start({ requestId: "same" })).status).toBe(200);
  expect((await start()).status).toBe(409);
});

it("passes the user's instructions to the harness", async () => {
  fx = await createRouteFixture();
  expect((await compact(fx.headId, { instructions: "Keep the API" })).status).toBe(200);
  expect(compactions(fx.headId)).toMatchObject([
    { text: "Context compacted, keeping: Keep the API" },
  ]);
});

it("refuses a running node and a draft", async () => {
  fx = await createRouteFixture();
  fx.child("a");
  expect((await compact("a")).status).toBe(409);
  fx.fake.script([turn(HOLD)]);
  await send(fx.headId, "Go");
  const busy = await compact(fx.headId);
  expect(busy.status).toBe(409);
  expect(errorOf(busy.json)).toMatchObject({ code: "conflict" });
  expect((await retry(fx.headId)).status).toBe(409);
});

it("says why when the harness has neither", async () => {
  fx = await createRouteFixture({
    harness: { off: { compact: "No compacting here.", retry: "No retry here." } },
  });
  const [compacted, retried] = [await compact(fx.headId), await retry(fx.headId)];
  expect([compacted.status, retried.status]).toEqual([409, 409]);
  expect(errorOf(compacted.json)).toMatchObject({
    code: "unsupported",
    message: "No compacting here.",
    details: { capability: "compact" },
  });
  expect(errorOf(retried.json)).toMatchObject({ code: "unsupported", message: "No retry here." });
});

it("has nothing to retry before the first turn", async () => {
  fx = await createRouteFixture();
  const refused = await retry(fx.headId);
  expect(refused.status).toBe(409);
  expect(errorOf(refused.json).message).toBe("This node has no turn to run again.");
});

it("runs the turn of a done node again, and the node is active for it", async () => {
  fx = await createRouteFixture();
  fx.child("a");
  fx.fake.script([turn(report)]);
  await fx.write("POST", "/threads/a/start");
  await eventually(() => expect(fx.thread("a").lifecycle).toBe("completed"));
  fx.fake.script([turn(HOLD)]);
  expect((await retry("a")).status).toBe(200);
  expect(fx.thread("a")).toMatchObject({ lifecycle: "active", reportedAt: null });
  expect(await fx.fake.activity({ sessionId: fx.session("a").sessionId })).toMatchObject({
    value: { kind: "running" },
  });
});

it("keeps a retried turn the user's when the user started it", async () => {
  fx = await createRouteFixture();
  fx.fake.script([turn({ kind: "text", text: "one" }), turn({ kind: "text", text: "two" })]);
  await send(fx.headId, "Go");
  await eventually(() => expect(fx.thread(fx.headId).lastTurn?.state.kind).toBe("completed"));
  expect((await retry(fx.headId)).status).toBe(200);
  await eventually(() =>
    expect(fx.thread(fx.headId).lastTurn).toMatchObject({
      by: "user",
      state: { kind: "completed" },
    }),
  );
});

it("lists the slash commands of a started node, and none for a draft", async () => {
  fx = await createRouteFixture();
  fx.fake.store.commands.add("review");
  fx.child("a");
  const commands = async (id: string) => (await fx.call("GET", `/threads/${id}/commands`)).json;
  expect(await commands(fx.headId)).toEqual({
    commands: [{ name: "review", source: "extension" }],
  });
  expect(await commands("a")).toEqual({ commands: [] });
  expect((await fx.call("GET", "/threads/nope/commands")).status).toBe(404);
});
