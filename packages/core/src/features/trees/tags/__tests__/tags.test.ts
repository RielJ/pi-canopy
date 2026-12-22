/** `suggest_tags` through a node's session, then Accept and Dismiss over HTTP. */
import {
  ThreadHeaderResponseSchema,
  ThreadResponseSchema,
} from "@pi-canopy/shared/threads/thread-routes";
import { afterEach, expect, it } from "vitest";
import {
  createRouteFixture,
  eventually,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";

let fx: RouteFixture;
afterEach(() => fx.close());

let sends = 0;
/** The head calls `suggest_tags` in a turn of its own. */
async function suggest(...tags: string[]): Promise<void> {
  fx.fake.script([
    turn({
      kind: "toolCall",
      name: "suggest_tags",
      toolKind: "other",
      paths: [],
      args: { tags },
      output: "",
    }),
  ]);
  sends += 1;
  const text = `go ${sends}`;
  await fx.write("POST", `/threads/${fx.headId}/messages`, { text });
  await eventually(async () => {
    expect(fx.messages(fx.headId)).toContain(text);
    const harness = await fx.fake.activity({ sessionId: fx.session(fx.headId).sessionId });
    expect(harness).toEqual({ ok: true, value: { kind: "idle" } });
  });
}

const tag = (action: "accept" | "dismiss", name: string) =>
  fx.write("POST", `/threads/${fx.headId}/tags/${action}`, { tag: name });

async function suggested(): Promise<string[]> {
  const { json } = await fx.call("GET", `/threads/${fx.headId}/header`);
  return ThreadHeaderResponseSchema.parse(json).header.suggestedTags;
}

it("shows suggestions in the header, and Accept makes one a tag", async () => {
  fx = await createRouteFixture();
  await suggest("API", "graph layout");
  expect(await suggested()).toEqual(["api", "graph-layout"]);
  const accepted = await tag("accept", "api");
  expect(accepted.status).toBe(200);
  expect(ThreadResponseSchema.parse(accepted.json).thread.tags).toEqual(["api"]);
  expect(await suggested()).toEqual(["graph-layout"]);
  expect((await tag("accept", "api")).status).toBe(200);
});

it("never suggests a dismissed tag again", async () => {
  fx = await createRouteFixture();
  await suggest("api");
  expect((await tag("dismiss", "api")).status).toBe(200);
  expect((await tag("dismiss", "api")).status).toBe(200);
  await suggest("api", "web");
  expect(await suggested()).toEqual(["web"]);
  expect(fx.thread(fx.headId).tags).toEqual([]);
});

it("refuses a tag nobody suggested, a ninth tag and an unknown thread", async () => {
  fx = await createRouteFixture();
  expect((await tag("accept", "api")).status).toBe(409);
  expect((await tag("dismiss", "api")).status).toBe(409);
  await suggest("api");
  await fx.write("PATCH", `/threads/${fx.headId}`, { tags: [..."abcdefgh"] });
  expect((await tag("accept", "api")).status).toBe(409);
  expect((await fx.write("POST", "/threads/nope/tags/accept", { tag: "api" })).status).toBe(404);
});

it("drops a suggestion the user typed as a tag", async () => {
  fx = await createRouteFixture();
  await suggest("api", "web");
  await fx.write("PATCH", `/threads/${fx.headId}`, { tags: ["api"] });
  expect(await suggested()).toEqual(["web"]);
});
