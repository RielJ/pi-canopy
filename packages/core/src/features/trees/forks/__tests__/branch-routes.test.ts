/** Side quest and add branch over HTTP. */
import { CreatedThreadResponseSchema } from "@pi-canopy/shared/threads/thread-requests";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createRouteFixture, eventually, type RouteFixture } from "../../__tests__/route-testing";

let fx: RouteFixture;
beforeEach(async () => {
  fx = await createRouteFixture();
});
afterEach(() => fx.close());

async function header(): Promise<unknown> {
  const { status, json } = await fx.call("GET", `/threads/${fx.headId}/header`);
  expect(status).toBe(200);
  return json;
}

it("spins off a side quest and leaves the source's header as it was", async () => {
  const before = await header();
  const made = await fx.write("POST", `/threads/${fx.headId}/side-quest`, { title: "Quest" });
  expect(made.status).toBe(200);
  const { threadId } = CreatedThreadResponseSchema.parse(made.json);
  await eventually(() => expect(fx.thread(threadId).brief).toBe("Goal: Quest."));
  expect(fx.thread(threadId)).toMatchObject({ kind: "side_quest", lifecycle: "draft" });
  expect(await header()).toEqual(before);
});

it("adds a branch that gets the user's brief", async () => {
  const made = await fx.write("POST", `/threads/${fx.headId}/branches`, {
    title: "Branch",
    brief: "Do the branch.",
    mode: "discuss",
    execution: "queued",
  });
  expect(made.status).toBe(200);
  const { threadId } = CreatedThreadResponseSchema.parse(made.json);
  await eventually(() => expect(fx.messages(threadId)).toEqual(["Do the branch."]));
});
