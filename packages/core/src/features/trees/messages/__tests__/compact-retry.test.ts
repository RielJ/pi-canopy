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

// Known gap (F111): the harness gets no `requestId` for a compaction, so it cannot tell a repeat.
it.fails("compacts once when a crash came before the reply was saved", async () => {
  fx = await createRouteFixture();
  expect((await compact(fx.headId, { requestId: "same" })).status).toBe(200);
  // What a crash right after the work leaves: the compaction, and no saved reply.
  const db = new DatabaseSync(join(fx.dir, "data", "canopy.sqlite"));
  const { changes } = db.prepare("DELETE FROM request_replays WHERE request_id = 'same'").run();
  db.close();
  if (changes !== 1) return; // Passing here makes `it.fails` fail: the setup is wrong.
  await compact(fx.headId, { requestId: "same" });
  expect(compactions(fx.headId)).toHaveLength(1);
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
