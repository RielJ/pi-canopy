/** A feature branch without commits has nothing to review, so its HEAD keeps its ordinary status. */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createBuildFixture, type RouteFixture } from "../../__tests__/route-testing";

let fx: RouteFixture;
let path: string;
beforeEach(async () => {
  fx = await createBuildFixture();
  const made = await fx.lifecycle.worktrees.ensure({ threadId: fx.headId, kind: "build" });
  if (made.kind !== "ready") throw new Error("no worktree");
  path = made.path;
  fx.child("built", { lifecycle: "completed" });
});
afterEach(() => fx.close());

const headState = async () =>
  (await fx.readModel.treeNodes(fx.headId))?.find(({ id }) => id === fx.headId)?.reviewState;

it("is ready for review only once the branch has a commit", async () => {
  expect(await headState()).toBeUndefined();
  expect(await fx.readModel.review(fx.headId)).toBeUndefined();

  await writeFile(join(path, "a.ts"), "a\n");
  expect(await headState()).toBeUndefined();

  fx.repo.git("-C", path, "add", "-A");
  fx.repo.git("-C", path, "commit", "--quiet", "--no-gpg-sign", "-m", "a");
  expect(await headState()).toBe("ready_for_review");
  expect(await fx.readModel.review(fx.headId)).toEqual({ state: "ready_for_review" });
});
