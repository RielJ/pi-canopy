/** The feature view's merge state on a real repo: a branch with no commits is not a merged one. */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createBuildFixture, type RouteFixture } from "../../__tests__/route-testing";

let fx: RouteFixture;
let head: { path: string; branch: string };
beforeEach(async () => {
  fx = await createBuildFixture();
  const made = await fx.lifecycle.worktrees.ensure({ threadId: fx.headId, kind: "build" });
  if (made.kind !== "ready" || made.branch === null) throw new Error("no worktree");
  head = { path: made.path, branch: made.branch };
});
afterEach(() => fx.close());

async function commit(path: string, file: string) {
  await writeFile(join(path, file), `${file}\n`);
  fx.repo.git("-C", path, "add", "-A");
  fx.repo.git("-C", path, "commit", "--quiet", "--no-gpg-sign", "-m", file);
}
const feature = async () => (await fx.readModel.treeSummary(fx.headId))?.feature;
const graft = async () =>
  expect((await fx.write("POST", `/roots/${fx.headId}/merge-feature`)).status).toBe(200);

it("calls a new branch empty, also once base moved on, until its first commit", async () => {
  expect(await feature()).toMatchObject({ mergeState: "none", isEmpty: true });
  await commit(fx.repo.path, "on-main.ts");
  expect(await feature()).toMatchObject({ mergeState: "none", isEmpty: true });
  await commit(head.path, "a.ts");
  expect(await feature()).toMatchObject({ mergeState: "none" });
  expect(await feature()).not.toHaveProperty("isEmpty");
});

it("counts commits only: uncommitted files leave the branch empty", async () => {
  await writeFile(join(head.path, "draft.ts"), "draft\n");
  expect(await feature()).toMatchObject({ mergeState: "none", isEmpty: true });
});

it("shows a grafted branch as merged, never empty", async () => {
  await commit(head.path, "a.ts");
  await graft();
  expect(await feature()).toMatchObject({ mergeState: "merged" });
  expect(await feature()).not.toHaveProperty("isEmpty");
});

it("shows a grafted branch as merged after a fast-forward to base", async () => {
  await commit(head.path, "a.ts");
  await graft();
  fx.repo.git("-C", head.path, "reset", "--quiet", "--hard", "main");
  expect(await feature()).toMatchObject({ mergeState: "merged" });
  expect(await feature()).not.toHaveProperty("isEmpty");
});

it("does not call a branch empty that was fast-forwarded into base by hand", async () => {
  await commit(head.path, "a.ts");
  fx.repo.git("-C", fx.repo.path, "merge", "--quiet", "--ff-only", head.branch);
  expect(await feature()).not.toHaveProperty("isEmpty");
});
