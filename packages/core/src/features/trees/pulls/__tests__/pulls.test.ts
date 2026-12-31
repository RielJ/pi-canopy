/** Pull and fork groups through their routes, on the fake harness and a real git repo. */
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CreatedThreadResponseSchema } from "@pi-canopy/shared/threads/thread-requests";
import { ThreadHeaderResponseSchema } from "@pi-canopy/shared/threads/thread-routes";
import { afterEach, describe, expect, it } from "vitest";
import {
  createBuildFixture,
  errorOf,
  eventually,
  HOLD,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";

let fx: RouteFixture;
afterEach(() => fx.close());

const post = (path: string, body: Record<string, unknown> = {}) => fx.write("POST", path, body);
const send = (id: string, text: string) => post(`/threads/${id}/messages`, { text });
const pull = (id: string, fromThreadId: string, body: Record<string, unknown> = {}) =>
  post(`/threads/${id}/pull`, { fromThreadId, ...body });
async function pulledFrom(id: string): Promise<string[]> {
  const { json } = await fx.call("GET", `/threads/${id}/header`);
  return ThreadHeaderResponseSchema.parse(json).header.pulledFrom;
}
/** Messages that waited together arrive as one text. */
const pulledInto = (id: string) =>
  fx
    .messages(id)
    .flatMap((text) => text.split(/\n\n(?=\[canopy\] )/))
    .filter((text) => text.startsWith("[canopy] The user pulled"));
/** Long enough for a wrong second message to have been sent. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

/** Sends a message and waits for the scripted reply to it. */
async function say(id: string, reply: string) {
  fx.fake.script([turn({ kind: "text", text: reply })]);
  expect((await send(id, `Ask for ${reply}`)).status).toBe(200);
  await eventually(async () => {
    expect(JSON.stringify(fx.session(id).entries)).toContain(`"${reply}"`);
    expect(await fx.nodes.sessions.isQuiet(id)).toBe(true);
  });
}

async function fork(title: string, mode?: "build"): Promise<string> {
  const res = await post(`/threads/${fx.headId}/fork`, {
    title,
    ...(mode === undefined ? {} : { mode }),
  });
  expect(res.status).toBe(200);
  return CreatedThreadResponseSchema.parse(res.json).threadId;
}

const complete = async (id: string) =>
  expect((await post(`/threads/${id}/complete`)).status).toBe(200);

/** A head that has replied, so it can be forked. */
async function boot() {
  fx = await createBuildFixture();
  await say(fx.headId, "Head reply.");
}

describe("pull", () => {
  it("sends the source's last reply once per request and names it in the header", async () => {
    await boot();
    const a = await fork("A");
    const b = await fork("B");
    await say(a, "Result of A.");
    expect((await pull(b, a, { requestId: "same" })).status).toBe(200);
    expect((await pull(b, a, { requestId: "same" })).status).toBe(200);
    await eventually(() => expect(pulledInto(b)).toHaveLength(1));
    expect(pulledInto(b)[0]).toContain("Result of A.");
    expect(await pulledFrom(b)).toEqual([a]);
    expect(await pulledFrom(a)).toEqual([]);

    // Asked for again, it is sent again and named once.
    expect((await pull(b, a)).status).toBe(200);
    await eventually(() => expect(pulledInto(b)).toHaveLength(2));
    expect(await pulledFrom(b)).toEqual([a]);
  });

  it("reads a done node without bringing its worktree back", async () => {
    await boot();
    const a = await fork("A", "build");
    await say(a, "Result of A.");
    const path = fx.thread(a).worktreePath ?? "";
    await complete(a);
    // The folder goes before its record: wait for the record.
    await eventually(() => expect(fx.thread(a).worktreePath).toBeNull());
    expect((await pull(fx.headId, a)).status).toBe(200);
    await eventually(() => expect(pulledInto(fx.headId)).toHaveLength(1));
    expect(existsSync(path)).toBe(false);
    expect(fx.thread(a).worktreePath).toBeNull();
  });

  it("says why it cannot", async () => {
    await boot();
    const a = await fork("A");
    fx.child("draft", { dependsOn: [a] });
    const status = async (target: string, source: string) => (await pull(target, source)).status;
    expect(await status(a, a)).toBe(400);
    expect(await status(a, "nope")).toBe(404);
    expect(await status("nope", a)).toBe(404);
    expect(await status("draft", a)).toBe(409);
    const silent = await pull(a, "draft");
    expect([silent.status, errorOf(silent.json).message]).toEqual([
      409,
      '"draft" has no result to pull yet.',
    ]);
    const other = await fx.call("POST", "/roots", {
      requestId: "other",
      repoPath: fx.repo.path,
      title: "Other",
    });
    expect(other.status).toBe(200);
    const otherHead = fx.records.listTrees({}).find(({ id }) => id !== fx.headId)?.id ?? "";
    expect(await status(otherHead, a)).toBe(400);
    await post(`/threads/${a}/drop`);
    expect(await status(a, fx.headId)).toBe(409);
    expect(await pulledFrom(a)).toEqual([]);
  });
});

describe("a fork group", () => {
  const group = (action: "pull" | "cancel", body: Record<string, unknown> = {}) =>
    post(`/forks/fg-${fx.headId}/${action}`, body);

  it("pulls every done fork into its source, and a repeat only what is new", async () => {
    await boot();
    const [a, b, open] = [await fork("A"), await fork("B"), await fork("Open")];
    expect((await group("pull")).status).toBe(409);
    await say(a, "Result of A.");
    await say(b, "Result of B.");
    await say(open, "Not done.");
    await complete(a);
    await complete(b);
    expect((await group("pull")).status).toBe(200);
    await eventually(() => expect(pulledInto(fx.headId)).toHaveLength(2));
    expect(pulledInto(fx.headId).join("\n")).toContain("Result of A.");
    expect(pulledInto(fx.headId).join("\n")).toContain("Result of B.");
    expect((await pulledFrom(fx.headId)).toSorted()).toEqual([a, b].toSorted());

    expect((await group("pull")).status).toBe(200);
    await pause();
    expect(pulledInto(fx.headId)).toHaveLength(2);

    expect((await post(`/threads/${a}/reopen`)).status).toBe(200);
    await say(a, "Better result.");
    await complete(a);
    expect((await group("pull")).status).toBe(200);
    await eventually(() => expect(pulledInto(fx.headId)).toHaveLength(3));
    expect(pulledInto(fx.headId)[2]).toContain("Better result.");
  });

  it("cancels the open forks, keeps the done one and all work", async () => {
    await boot();
    const [done, open] = [await fork("Done"), await fork("Open", "build")];
    await say(done, "Result.");
    await complete(done);
    fx.fake.script([turn(HOLD)]);
    await send(open, "go");
    const record = fx.lifecycle.worktrees.recordOf({ threadId: open, kind: "edit" });
    await writeFile(join(record?.path ?? "", "new.ts"), "own\n");
    // A child the head proposed is not a fork.
    fx.child("child", { dependsOn: [open], lifecycle: "draft" });

    expect((await group("cancel")).status).toBe(200);
    expect((await group("cancel")).status).toBe(200);
    expect([done, open].map((id) => fx.thread(id).lifecycle)).toEqual(["completed", "dropped"]);
    expect(fx.thread("child").lifecycle).not.toBe("dropped");
    expect(existsSync(record?.path ?? "")).toBe(false);
    expect(fx.repo.git("show", `${record?.branch}:new.ts`)).toBe("own\n");
  });

  it("answers 404 for a group that is not there", async () => {
    await boot();
    expect((await group("pull")).status).toBe(404);
    expect((await group("cancel")).status).toBe(404);
  });
});
