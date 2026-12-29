/** The Changes view over HTTP, on a real git repo and the fake harness. */
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ChangesResponseSchema,
  TreeChangesResponseSchema,
} from "@pi-canopy/shared/changes/changes";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  createRouteFixture,
  eventually,
  HOLD,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";
import type { NewThread } from "../../records/thread-records";

let fx: RouteFixture;
beforeEach(async () => {
  fx = await createRouteFixture();
});
afterEach(() => fx.close());

/** Starts a node and writes `name` in its folder while its first turn runs. */
async function working(id: string, fields: Partial<NewThread> = {}): Promise<string> {
  fx.child(id, fields);
  fx.fake.script([turn({ kind: "text", text: "On it." }, HOLD)]);
  expect((await fx.write("POST", `/threads/${id}/start`)).status).toBe(200);
  await eventually(() => expect(fx.nodes.snapshots.list(id)).toHaveLength(1));
  const path = fx.thread(id).worktreePath;
  if (path === null) throw new Error(`${id} has no folder`);
  await writeFile(join(path, `${id}.txt`), `${id}\n`);
  return path;
}

async function endTurn(id: string): Promise<void> {
  fx.fake.release({ sessionId: fx.session(id).sessionId });
  await eventually(() => expect(fx.nodes.snapshots.list(id)[0]?.after).not.toBeNull());
}

const read = async (path: string) => {
  const { status, json } = await fx.call("GET", path);
  expect(status).toBe(200);
  return json;
};
const changes = async (id: string, query = "") =>
  ChangesResponseSchema.parse(await read(`/threads/${id}/changes${query}`));
const tree = async (id: string, query = "") =>
  TreeChangesResponseSchema.parse(await read(`/threads/${id}/changes/tree${query}`));

it("shows a node's changes while it runs, after, and once its folder is gone", async () => {
  // Canopy does not remind a side quest that ends its turn: a reminder would start turn 2.
  const path = await working("a", { kind: "side_quest" });
  const running = await changes("a");
  expect(running).toMatchObject({
    scope: { kind: "all" },
    turns: [{ turn: 1, recorded: "full" }],
    files: [{ path: "a.txt", change: "added", hunks: [{ turn: 1, newStart: 1 }] }],
  });
  await endTurn("a");
  expect(await changes("a")).toEqual(running);
  expect((await changes("a", "?turn=1")).scope).toEqual({ kind: "turn", turn: 1 });

  expect((await fx.write("POST", `/threads/a/drop`)).status).toBe(200);
  await eventually(() => expect(existsSync(path)).toBe(false));
  expect((await changes("a")).files).toEqual(running.files);
});

it("groups a head's changes by node, in tree order", async () => {
  await working("a");
  fx.child("lead", { role: "lead", mode: "discuss" });
  await working("below", { parentId: "lead" });
  const dropped = await working("dropped");
  expect(existsSync(dropped)).toBe(true);
  expect((await fx.write("POST", `/threads/dropped/drop`)).status).toBe(200);

  const { nodes, review } = await tree(fx.headId);
  expect(review).toBeNull();
  expect(
    nodes.map((node) => [node.threadId, node.subHeadId, node.files.map((f) => f.path)]),
  ).toEqual([
    ["a", null, ["a.txt"]],
    ["lead", null, []],
    ["below", "lead", ["below.txt"]],
  ]);
  expect((await tree("lead")).nodes.map((node) => [node.threadId, node.subHeadId])).toEqual([
    ["below", null],
  ]);
  const only = await tree(fx.headId, "?node=below&turn=2");
  expect(only.nodes).toMatchObject([{ threadId: "below", turns: [{ turn: 1 }], files: [] }]);
});

it("answers 404 for a thread there is not, and a node outside the head", async () => {
  expect((await fx.call("GET", "/threads/none/changes")).status).toBe(404);
  fx.child("a");
  expect((await fx.call("GET", `/threads/a/changes/tree?node=${fx.headId}`)).status).toBe(404);
  expect((await fx.call("GET", "/threads/a/changes?turn=1&commit=abcdef1")).status).toBe(400);
});
