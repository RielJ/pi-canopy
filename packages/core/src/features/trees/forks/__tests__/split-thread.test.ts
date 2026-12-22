/** Split with AI through the routes, on the fake harness and a git repo. */
import { type ForkGroupView, ForkGroupViewSchema } from "@pi-canopy/shared/cards/fork-group";
import type { ServerMessage } from "@pi-canopy/shared/sync/sync";
import { SplitRequestSchema } from "@pi-canopy/shared/threads/thread-requests";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OneShotResult } from "@/features/harness/port/one-shot";
import { createTopicRegistry } from "@/features/sync/topics";
import {
  createBuildFixture,
  eventually,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";
import { openBelow } from "../../children/settle";
import { parseSplitDrafts } from "../split-drafts";
import { createSplitRecords } from "../split-records";
import { createSplitThread } from "../split-thread";

const REPLY = JSON.stringify({
  threads: [
    { title: "API", brief: "Build the API.", mode: "build" },
    { title: "Page", brief: "Build the page.", mode: "build", dependsOn: [0] },
  ],
});

let fx: RouteFixture;
let received: ServerMessage[];

const post = (path: string, body: Record<string, unknown> = {}) => fx.write("POST", path, body);
const split = (body: Record<string, unknown> = {}) => post(`/threads/${fx.headId}/split`, body);

function group(): ForkGroupView | undefined {
  const last = received.findLast(
    (message) => message.type === "thread.forks" || message.type === "thread.snapshot",
  );
  if (last?.type === "thread.forks") return last.groups[0];
  return last?.type === "thread.snapshot" ? last.forks[0] : undefined;
}

const drafts = () =>
  fx.records.listThreads({ treeId: fx.headId }).filter(({ parentId }) => parentId === fx.headId);

/** The small model answers when the test says so. */
function heldReply() {
  let resolve: (result: OneShotResult) => void = () => {};
  const held = new Promise<OneShotResult>((done) => {
    resolve = done;
  });
  const oneShot = vi.spyOn(fx.fake, "oneShot").mockReturnValue(held);
  return { answer: (value: string) => resolve({ ok: true, value }), oneShot };
}

beforeEach(async () => {
  const topics = createTopicRegistry();
  received = [];
  fx = await createBuildFixture({ topics });
  fx.fake.script([turn({ kind: "text", text: "An API and a page." })]);
  await post(`/threads/${fx.headId}/messages`, { text: "What do we need?" });
  await eventually(async () => {
    const said = JSON.stringify(fx.session(fx.headId).entries).includes("An API and a page.");
    if (!said || !(await fx.nodes.sessions.isQuiet(fx.headId))) throw new Error("no reply yet");
  });
  await topics.start({ topic: "thread", id: fx.headId }, (message) => received.push(message));
});
afterEach(() => fx.close());

describe("split with AI", () => {
  it("shows the split running, then adds drafts only the user starts", async () => {
    const { answer, oneShot } = heldReply();
    expect((await split({ hint: "Two parts." })).status).toBe(200);
    await eventually(() =>
      expect(group()).toMatchObject({ state: "open", total: 0, split: { state: "running" } }),
    );
    const input = oneShot.mock.calls[0]?.[0].input;
    expect(input).toContain("Agent: An API and a page.");
    expect(input).toContain("Hint from the user: Two parts.");
    expect((await split()).status).toBe(409);

    answer(REPLY);
    await eventually(() => expect(group()?.total).toBe(2));
    const shown = ForkGroupViewSchema.parse(group());
    expect(shown.split).toBeUndefined();
    expect(shown.branches.map(({ title }) => title)).toEqual(["API", "Page"]);
    expect(shown.branches[1]?.waitsOn).toMatchObject([{ title: "API" }]);

    // Neither the wave nor the head's own work takes them up.
    fx.nodes.scheduler.kick(fx.headId);
    expect(drafts().map(({ lifecycle }) => lifecycle)).toEqual(["draft", "draft"]);
    expect(openBelow(fx.records, fx.thread(fx.headId))).toEqual([]);
  });

  it("starts a draft with its brief", async () => {
    vi.spyOn(fx.fake, "oneShot").mockResolvedValue({ ok: true, value: REPLY });
    await split({ mode: "discuss" });
    await eventually(() => expect(drafts()).toHaveLength(2));
    const [api] = drafts();
    if (api === undefined) throw new Error("no draft");
    expect(api.mode).toBe("discuss");
    expect((await post(`/threads/${api.id}/start`)).status).toBe(200);
    await eventually(() =>
      expect(JSON.stringify(fx.session(api.id).entries)).toContain("Build the API."),
    );
  });

  it("shows why it failed, and a retry replaces the failure", async () => {
    const oneShot = vi.spyOn(fx.fake, "oneShot");
    oneShot.mockResolvedValueOnce({ ok: true, value: "Sure, here are some ideas." });
    await split();
    await eventually(() =>
      expect(group()?.split).toMatchObject({
        state: "failed",
        error: "The model did not answer with a list of threads.",
      }),
    );
    oneShot.mockResolvedValueOnce({ ok: true, value: REPLY });
    expect((await split()).status).toBe(200);
    await eventually(() => expect(group()?.total).toBe(2));
    expect(group()?.split).toBeUndefined();
  });

  it("adds no drafts once cancelled", async () => {
    const { answer } = heldReply();
    await split();
    await eventually(() => expect(group()?.split?.state).toBe("running"));
    expect((await post(`/forks/${group()?.id}/cancel`)).status).toBe(200);
    answer(REPLY);
    await eventually(() => expect(group()).toBeUndefined());
    expect(drafts()).toEqual([]);
  });

  it("runs a split again that a restart cut off", async () => {
    const splits = createSplitRecords({ store: fx.store });
    const request = SplitRequestSchema.parse({ requestId: "cut" });
    splits.save({ threadId: fx.headId, request, anchor: "gone", error: null });
    vi.spyOn(fx.fake, "oneShot").mockResolvedValue({ ok: true, value: REPLY });
    const head = fx.session(fx.headId);
    createSplitThread({
      records: fx.records,
      splits,
      registry: fx.registry,
      readTranscript: async () => head.entries,
      signal: new AbortController().signal,
      log: pino({ level: "silent" }),
    }).start();
    await eventually(() => expect(drafts()).toHaveLength(2));
    expect(splits.get(fx.headId)).toBeUndefined();
  });

  it("refuses an anchor that is not a row", async () => {
    expect((await split({ anchorKey: "nope" })).status).toBe(400);
  });
});

describe("parseSplitDrafts", () => {
  it("reads fenced JSON, and drops a dependency on itself or a later draft", () => {
    const threads = [
      { title: "a", brief: "A.", mode: "build", dependsOn: [0, 1] },
      { title: "b", brief: "B.", mode: "discuss", dependsOn: [0, 0] },
    ];
    const parsed = parseSplitDrafts(`\`\`\`json\n${JSON.stringify({ threads })}\n\`\`\``);
    expect(parsed?.map(({ dependsOn }) => dependsOn)).toEqual([[], [0]]);
    expect(parseSplitDrafts('{"threads": []}')).toBeUndefined();
  });
});
