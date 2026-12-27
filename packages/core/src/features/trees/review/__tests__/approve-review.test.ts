/** A feature root's review gate and its feature view, from nodes at work to a second graft. */
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TreeChangesResponseSchema } from "@pi-canopy/shared/changes/changes";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  createBuildFixture,
  errorOf,
  eventually,
  HOLD,
  report,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";

let fx: RouteFixture;
beforeEach(async () => {
  fx = await createBuildFixture();
});
afterEach(() => fx.close());

const approve = (body = {}) => fx.write("POST", `/roots/${fx.headId}/review/approve`, body);
const graft = async () => (await fx.write("POST", `/roots/${fx.headId}/merge-feature`)).json;
const review = async () =>
  TreeChangesResponseSchema.parse((await fx.call("GET", `/threads/${fx.headId}/changes/tree`)).json)
    .review;
const feature = async () => (await fx.readModel.treeSummary(fx.headId))?.feature;
const states = async () =>
  (await fx.readModel.treeNodes(fx.headId))?.map(({ reviewState }) => reviewState);

/** The node writes `file` in its worktree and reports, so the file lands on the head's branch. */
async function work(id: string, file: string, start: () => Promise<unknown>): Promise<void> {
  fx.fake.script([turn(HOLD, report)]);
  await start();
  await eventually(() => expect(fx.thread(id).lastTurn?.state.kind).toBe("running"));
  await writeFile(join(fx.thread(id).worktreePath ?? "", file), `${file}\n`);
  fx.fake.release({ sessionId: fx.session(id).sessionId });
  await eventually(() => expect(fx.thread(id).lifecycle).toBe("completed"));
}
const start = (id: string) => () => fx.write("POST", `/threads/${id}/start`);
const say = (id: string) => () =>
  fx.write("POST", `/threads/${id}/messages`, { text: "One more thing" });

it("opens for approval once every node is done, and the next turn takes the approval back", async () => {
  fx.child("a");
  fx.child("b", { dependsOn: ["a"] });
  await work("a", "a.txt", start("a"));
  // `b` starts by itself once `a` is done.
  await eventually(async () => expect(await review()).toMatchObject({ nodesDone: 1 }));
  expect(await review()).toEqual({ state: "not_ready", nodesDone: 1, nodesTotal: 2 });
  expect(await feature()).toMatchObject({ mergeState: "none", progress: { done: 1, total: 2 } });
  expect(errorOf((await approve()).json).message).toContain("still at work");

  // The head reads both results. Its turn on the second would take an approval back.
  await eventually(() => {
    expect(fx.messages(fx.headId)).toHaveLength(2);
    expect(fx.thread(fx.headId).lastTurn?.state.kind).toBe("completed");
  });
  fx.records.updateThread({ id: "b", patch: { lifecycle: "dropped" } });
  expect(await review()).toEqual({ state: "ready_for_review" });
  expect(await states()).toEqual(["ready_for_review", undefined, undefined]);

  const approved = await approve({ requestId: "same" });
  expect(approved).toMatchObject({ status: 200, json: { state: "approved" } });
  expect(await approve({ requestId: "same" })).toEqual(approved);
  expect(await review()).toEqual(approved.json);

  await work("a", "more.txt", say("a"));
  expect(await review()).toEqual({ state: "ready_for_review" });
});

/** A commit on the head's own branch. */
async function commitOnHead(): Promise<void> {
  const made = await fx.lifecycle.worktrees.ensure({ threadId: fx.headId, kind: "build" });
  if (made.kind !== "ready") throw new Error("no worktree");
  await writeFile(join(made.path, "head.txt"), "head\n");
  fx.repo.git("-C", made.path, "add", "-A");
  fx.repo.git("-C", made.path, "commit", "--quiet", "--no-gpg-sign", "-m", "head");
}

it("takes a head that builds alone as the feature, ready once its turn ends", async () => {
  await commitOnHead();
  expect(await feature()).toMatchObject({ progress: { done: 0, total: 1 } });
  expect(await review()).toEqual({ state: "not_ready", nodesDone: 0, nodesTotal: 1 });

  await say(fx.headId)();
  await eventually(async () => expect(await review()).toEqual({ state: "ready_for_review" }));
  expect(await feature()).toMatchObject({ mergeState: "none", progress: { done: 1, total: 1 } });
});

it("has no review state for a branch without commits, unless it was approved", async () => {
  await say(fx.headId)();
  await eventually(async () => expect(await feature()).toMatchObject({ progress: { done: 1 } }));
  expect(await feature()).toMatchObject({ isEmpty: true });
  expect([await review(), await states()]).toEqual([null, [undefined]]);
  expect((await approve()).status).toBe(409);

  await commitOnHead();
  expect(await review()).toEqual({ state: "ready_for_review" });
  expect((await approve()).status).toBe(200);
  // The commit is taken back; the approval stays.
  fx.repo.git(
    "-C",
    fx.thread(fx.headId).worktreePath ?? "",
    "reset",
    "--quiet",
    "--hard",
    "HEAD~1",
  );
  expect(await feature()).toMatchObject({ isEmpty: true });
  expect(await review()).toMatchObject({ state: "approved" });
});

it("offers Clean up after a graft, and Graft again after later work", async () => {
  fx.child("a");
  await work("a", "a.txt", start("a"));
  expect(await graft()).toMatchObject({ result: "merged" });
  expect(await feature()).toMatchObject({ mergeState: "merged", cleanup: "offered" });
  expect([await review(), (await approve()).status]).toEqual([null, 409]);

  await fx.write("POST", `/roots/${fx.headId}/cleanup`, { keep: true });
  expect(await feature()).toMatchObject({ mergeState: "merged", cleanup: "kept" });

  await work("a", "later.txt", say("a"));
  const reopened = await feature();
  expect(reopened).toMatchObject({ mergeState: "none" });
  expect(reopened?.cleanup).toBeUndefined();
  expect(await graft()).toMatchObject({ result: "merged" });
  expect(fx.repo.git("show", "main:later.txt")).toBe("later.txt\n");
  expect(await feature()).toMatchObject({ mergeState: "merged", cleanup: "offered" });
});

it("sees work that came after a graft with nothing to land", async () => {
  fx.child("a");
  fx.fake.script([turn(report)]);
  await start("a")();
  await eventually(() => expect(fx.thread("a").lifecycle).toBe("completed"));
  expect(await graft()).toEqual({ result: "already_merged" });
  expect(await feature()).toMatchObject({ mergeState: "merged" });
  await work("a", "a.txt", say("a"));
  expect(await feature()).toMatchObject({ mergeState: "none" });
});

it("shows the files of a conflict", async () => {
  fx.child("a");
  await work("a", "README.md", start("a"));
  await rm(join(fx.repo.path, "README.md"));
  fx.repo.commit("gone on main");
  expect(await graft()).toEqual({ result: "conflict", files: ["README.md"] });
  expect(await feature()).toMatchObject({ mergeState: "conflict", conflictFiles: ["README.md"] });
});
