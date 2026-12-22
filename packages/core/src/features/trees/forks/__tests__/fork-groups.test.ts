/** Fork group cards on the `thread` topic, through the routes on the fake harness and a git repo. */
import { type ForkGroupView, ForkGroupViewSchema } from "@pi-canopy/shared/cards/fork-group";
import type { ServerMessage } from "@pi-canopy/shared/sync/sync";
import { CreatedThreadResponseSchema } from "@pi-canopy/shared/threads/thread-requests";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTopicRegistry, type TopicRegistry } from "@/features/sync/topics";
import {
  createBuildFixture,
  eventually,
  HOLD,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";

let fx: RouteFixture;
let topics: TopicRegistry;
let received: ServerMessage[];
afterEach(() => fx.close());

const post = (path: string, body: Record<string, unknown> = {}) => fx.write("POST", path, body);

async function say(id: string, reply: string) {
  fx.fake.script([turn({ kind: "text", text: reply })]);
  expect((await post(`/threads/${id}/messages`, { text: `Ask for ${reply}` })).status).toBe(200);
  await eventually(async () => {
    expect(JSON.stringify(fx.session(id).entries)).toContain(`"${reply}"`);
    expect(await fx.nodes.sessions.isQuiet(id)).toBe(true);
  });
}

async function fork(title: string, body: Record<string, unknown> = {}): Promise<string> {
  const res = await post(`/threads/${fx.headId}/fork`, { title, ...body });
  expect(res.status).toBe(200);
  return CreatedThreadResponseSchema.parse(res.json).threadId;
}

const act = async (id: string, action: string) =>
  expect((await post(`/threads/${id}/${action}`)).status).toBe(200);

async function boot() {
  topics = createTopicRegistry();
  received = [];
  fx = await createBuildFixture({ topics });
  await say(fx.headId, "Head reply.");
}

/** Subscribes to the head's thread, and gives the groups of its snapshot. */
async function subscribe(): Promise<ForkGroupView[]> {
  received = [];
  await topics.start({ topic: "thread", id: fx.headId }, (message) => {
    received.push(message);
  });
  return groups();
}

/** The groups the subscriber has now. */
function groups(): ForkGroupView[] {
  const last = received.findLast(
    (message) => message.type === "thread.forks" || message.type === "thread.snapshot",
  );
  if (last?.type === "thread.forks") return last.groups;
  if (last?.type === "thread.snapshot") return last.forks;
  throw new Error("no snapshot");
}

const branch = (id: string) => groups()[0]?.branches.find((item) => item.id === id);
const lastRowKey = () =>
  fx.session(fx.headId).entries.findLast(({ kind }) => kind !== "usage")?.key;

describe("fork group cards", () => {
  it("shows the user's forks, not the children a node proposed", async () => {
    await boot();
    fx.child("proposed");
    expect(await subscribe()).toEqual([]);
    const a = await fork("A");
    const b = await fork("B");
    await eventually(() => expect(groups()[0]?.branches.map(({ id }) => id)).toEqual([a, b]));
    const [group] = groups();
    expect(ForkGroupViewSchema.parse(group)).toEqual(group);
    expect(group).toMatchObject({
      id: `fg-${fx.headId}`,
      state: "open",
      settled: 0,
      total: 2,
      anchorKey: lastRowKey(),
    });
    expect(group).not.toHaveProperty("split");
    expect(branch(a)).toMatchObject({ title: "A", canComplete: true, canReopen: false });
    expect(await subscribe()).toEqual([group]);
  });

  it("follows a rename, a completion with its summary, a pull, a reopen and a drop", async () => {
    await boot();
    const a = await fork("A");
    await say(a, "Result of A.");
    await subscribe();
    fx.records.updateThread({ id: a, patch: { title: "Renamed" } });
    await eventually(() => expect(branch(a)?.title).toBe("Renamed"));

    await act(a, "complete");
    await eventually(() =>
      expect(branch(a)).toMatchObject({
        status: { kind: "done" },
        summary: "Result of A.",
        canComplete: false,
        canReopen: true,
        pulled: false,
      }),
    );
    expect(groups()[0]).toMatchObject({ state: "settled", settled: 1 });

    expect((await post(`/threads/${fx.headId}/pull`, { fromThreadId: a })).status).toBe(200);
    await eventually(() => expect(branch(a)?.pulled).toBe(true));

    await act(a, "reopen");
    await eventually(() => expect(branch(a)?.canReopen).toBe(false));
    expect(branch(a)).not.toHaveProperty("summary");
    expect(groups()[0]?.state).toBe("open");

    await act(a, "drop");
    await eventually(() => expect(groups()[0]?.state).toBe("cancelled"));
    expect(branch(a)).toMatchObject({ canComplete: false, canReopen: true });
  });

  it("settles when the open fork is archived, and offers no Reopen the route refuses", async () => {
    await boot();
    const a = await fork("A");
    await subscribe();
    await act(a, "complete");
    fx.records.updateThread({ id: a, patch: { archived: true } });
    await eventually(() =>
      expect(branch(a)).toMatchObject({ status: { kind: "archived" }, canReopen: false }),
    );
    expect((await post(`/threads/${a}/reopen`)).status).toBe(409);
    const b = await fork("B");
    await eventually(() => expect(groups()[0]).toMatchObject({ state: "open", settled: 1 }));
    fx.records.updateThread({ id: b, patch: { archived: true } });
    await eventually(() => expect(groups()[0]).toMatchObject({ state: "settled", settled: 2 }));
  });

  it("offers Complete exactly when the route takes it", async () => {
    await boot();
    const a = await fork("A");
    await subscribe();
    fx.fake.script([turn(HOLD)]);
    expect((await post(`/threads/${a}/messages`, { text: "Work" })).status).toBe(200);
    await eventually(() => expect(branch(a)?.canComplete).toBe(false));
    expect((await post(`/threads/${a}/complete`)).status).toBe(409);
    await fx.fake.abort({ sessionId: fx.session(a).sessionId });
    await eventually(() => expect(branch(a)?.canComplete).toBe(true));
    fx.child("below", { parentId: a });
    await eventually(() => expect(branch(a)?.canComplete).toBe(false));
    expect((await post(`/threads/${a}/complete`)).status).toBe(409);
  });

  it("keeps the row a fork was made at, and finds one for a fork from before", async () => {
    await boot();
    const anchorKey = lastRowKey();
    const old = await fork("Old", { anchorKey });
    await say(fx.headId, "Later reply.");
    await act(old, "drop");
    expect(lastRowKey()).not.toBe(anchorKey);
    expect((await subscribe())[0]?.anchorKey).toBe(anchorKey);

    const createdAt = Date.now() + 1000;
    fx.records.createThread({
      id: "legacy",
      treeId: fx.headId,
      parentId: fx.headId,
      kind: "fork",
      title: "Legacy",
      mode: "discuss",
      createdAt,
    });
    const before = fx
      .session(fx.headId)
      .entries.findLast(
        (entry) => "at" in entry && entry.at !== undefined && entry.at <= createdAt,
      );
    expect((await subscribe())[0]?.anchorKey).toBe(before?.key ?? `fg-${fx.headId}`);
  });

  it("reads a done fork's transcript once, without opening its session", async () => {
    await boot();
    const a = await fork("A");
    await say(a, "Result of A.");
    await act(a, "complete");
    const { sessionId } = fx.session(a);
    const read = vi.spyOn(fx.fake, "transcript");
    const attach = vi.spyOn(fx.fake, "attach");
    await subscribe();
    for (const title of ["B", "C", "D"]) {
      fx.records.updateThread({ id: a, patch: { title } });
      await eventually(() => expect(branch(a)?.title).toBe(title));
    }
    expect(read.mock.calls.filter(([args]) => args.sessionId === sessionId)).toHaveLength(1);
    expect(attach).not.toHaveBeenCalled();
  });
});
