/** canopy asks to close a session once every session it started is finished, through the real routes. */
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  createRouteFixture,
  eventually,
  HOLD,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";
import { createGraftRecords } from "../../graft/graft-records";

const REPO = { path: "/repo", baseBranch: "main", baseSha: "abc1234def" };

let fx: RouteFixture;
let clock: number;
beforeEach(async () => {
  clock = 1_000;
  fx = await createRouteFixture({ now: () => (clock += 1) });
  start("a");
  fx.records.updateThread({
    id: fx.headId,
    patch: { lastTurn: { by: "user", state: { kind: "completed", endedAt: clock } } },
  });
});
afterEach(() => fx.close());

function start(id: string) {
  fx.records.createTree({
    tree: {
      harness: "pi",
      projectId: null,
      repo: REPO,
      title: id,
      driverId: fx.headId,
      createdAt: (clock += 1),
    },
    head: { id, title: id, mode: "discuss" },
  });
}
const header = async () => {
  const found = await fx.readModel.header(fx.headId);
  return { summary: found?.started?.completeSummary, status: found?.status.kind };
};
const heard = (id: string) => () =>
  expect(fx.messages(fx.headId).some((text) => text.includes(`"${id}" you started`))).toBe(true);
const close = async (id: string) =>
  expect((await fx.write("POST", `/threads/${id}/close-tree`, { outcome: "done" })).status).toBe(
    200,
  );
/** Closes it, and lets the head's turn about it end. `during` runs while that turn works. */
async function finish(id: string, during: () => void | Promise<void> = () => {}) {
  fx.fake.script([turn(HOLD)]);
  await close(id);
  await eventually(heard(id));
  await eventually(async () => expect((await header()).status).toBe("discussing"));
  await during();
  fx.fake.release({ sessionId: fx.session(fx.headId).sessionId });
  await eventually(async () => expect((await header()).status).not.toBe("discussing"));
}
const merged = (treeId: string) =>
  createGraftRecords({ store: fx.store }).save({
    treeId,
    state: "merged",
    conflictFiles: [],
    squash: undefined,
    updatedAt: clock,
  });
const dismiss = () => fx.write("POST", `/threads/${fx.headId}/feature-complete/dismiss`);
const ONE_CLOSED = "All sessions finished: 1 closed without merging.";

it("asks once the turn about the last one ends, and not while it works", async () => {
  start("b");
  merged("b");
  await finish("a");
  expect(await header()).toEqual({ summary: undefined, status: "waiting" });
  await finish("b", async () => expect((await header()).summary).toBeUndefined());
  expect(await header()).toEqual({
    summary: "All sessions finished: 1 merged, 1 closed without merging.",
    status: "needs_you",
  });
});

it("shows the summary the agent proposed instead", async () => {
  await finish("a", () => {
    fx.records.updateThread({ id: fx.headId, patch: { pendingCompletion: "Search shipped." } });
  });
  expect(await header()).toEqual({ summary: "Search shipped.", status: "needs_you" });
});

it("takes the card back when a session is open again", async () => {
  await finish("a");
  expect((await header()).summary).toBe(ONE_CLOSED);
  fx.records.updateTree({ id: "a", patch: { closed: null } });
  expect(await header()).toEqual({ summary: undefined, status: "waiting" });
});

it("closes nothing by itself, and closes the session when the user confirms", async () => {
  await finish("a");
  expect(fx.records.getTree(fx.headId)?.closed).toBeNull();
  const confirmed = await fx.write("POST", `/threads/${fx.headId}/feature-complete`);
  expect(confirmed.status).toBe(200);
  expect(fx.records.getTree(fx.headId)?.closed).toMatchObject({ outcome: "done" });
  expect((await header()).summary).toBeUndefined();
});

it("stays away once dismissed, until more sessions start and finish", async () => {
  expect((await dismiss()).status).toBe(409);
  await finish("a");
  expect((await dismiss()).status).toBe(200);
  expect((await header()).summary).toBeUndefined();
  // On record, so a restart changes nothing.
  expect(fx.thread(fx.headId).completionDismissedAt).toBeGreaterThan(0);
  fx.records.updateTree({ id: "a", patch: { closed: null } });
  await finish("a");
  expect((await header()).summary).toBeUndefined();

  start("b");
  expect(await header()).toEqual({ summary: undefined, status: "waiting" });
  await finish("b");
  expect((await header()).summary).toBe("All sessions finished: 2 closed without merging.");
});

it("dismisses a summary the agent proposed", async () => {
  fx.records.updateThread({ id: fx.headId, patch: { pendingCompletion: "Search shipped." } });
  expect((await dismiss()).status).toBe(200);
  expect(fx.thread(fx.headId).pendingCompletion).toBeNull();
  expect(await header()).toEqual({ summary: undefined, status: "waiting" });
});
