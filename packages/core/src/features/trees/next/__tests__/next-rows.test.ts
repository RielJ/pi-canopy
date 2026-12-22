/** The Your-turn rows on the graph topic, over real nodes on the fake harness. */
import type { JsonObject } from "@pi-canopy/shared/json";
import { type ServerMessage, ServerMessageSchema } from "@pi-canopy/shared/sync/sync";
import { pino } from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { RequestIdSchema } from "@/features/harness/port/ids";
import { createTopicRegistry, type TopicRegistry } from "@/features/sync/topics";
import { createReadModel } from "../../read-model/read-model";
import {
  callTool,
  createNodeFixture,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import { registerGraphTopic } from "../../sync/graph-topic";

const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };

let fx: NodeFixture;
let topics: TopicRegistry;
let calls = 0;

beforeEach(async () => {
  fx = await createNodeFixture();
  topics = createTopicRegistry();
  const { waits, needsYou } = fx.nodes;
  registerGraphTopic({
    topics,
    records: fx.records,
    registry: fx.registry,
    readModel: createReadModel({ ...fx, waits, needsYou }),
    log: pino({ level: "silent" }),
  });
});
afterEach(() => fx.close());

const call = (threadId: string, name: string, input: JsonObject) =>
  callTool(fx, { threadId, name, input, callId: `c${(calls += 1)}` });

/** An idle node below `parentId` that asked the user `question`. */
async function asking(id: string, question: string, lastActivityAt: number, parentId = fx.headId) {
  fx.records.createThread({
    id,
    treeId: fx.headId,
    parentId,
    kind: "fork",
    title: id,
    mode: "discuss",
  });
  await call(id, "ask_user", { question });
  fx.records.updateThread({ id, patch: { lastActivityAt } });
}

async function subscribe(params: { rootId?: string; projectId?: string } = {}) {
  const sent: Extract<ServerMessage, { type: "next.rows" }>[] = [];
  const stop = await topics.start({ topic: "graph", ...params }, (message) => {
    const parsed = ServerMessageSchema.parse(message);
    if (parsed.type === "next.rows") sent.push(parsed);
  });
  if (stop === undefined) throw new Error("no graph topic");
  return { sent, stop, ids: () => sent.at(-1)?.rows.map((row) => row.threadId) };
}

it("starts with the threads that need the user, oldest activity first", async () => {
  await asking("later", "Which name?", 200);
  await asking("sooner", "\n  Which port?\nThe old one is taken.", 100);

  const next = await subscribe({ rootId: fx.headId });
  expect(next.sent).toHaveLength(1);
  expect(next.sent[0]).toMatchObject({
    rootId: fx.headId,
    rows: [
      { group: "needs-you", threadId: "sooner", title: "sooner", meta: "Which port?" },
      { group: "needs-you", threadId: "later", title: "later", meta: "Which name?" },
    ],
  });
  next.stop();
});

it("sends the rows again only when they changed", async () => {
  const next = await subscribe();
  expect(next.sent).toEqual([{ type: "next.rows", rows: [] }]);

  await asking("a", "Which name?", 100);
  await vi.waitFor(() => expect(next.ids()).toEqual(["a"]));
  await vi.waitFor(() => expect(next.sent.at(-1)?.rows[0]?.lastActivityAt).toBe(100));
  const count = next.sent.length;

  fx.records.updateThread({ id: fx.headId, patch: { tags: ["other"] } });
  fx.records.touch("a");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(next.sent).toHaveLength(count);

  fx.records.updateThread({ id: "a", patch: { lifecycle: "dropped" } });
  await vi.waitFor(() => expect(next.ids()).toEqual([]));
  next.stop();
});

it("drops the row while the node works, and brings it back when the turn ends", async () => {
  await asking("a", "Which name?", 100);
  const next = await subscribe();
  expect(next.ids()).toEqual(["a"]);

  fx.fake.script([HELD]);
  await fx.nodes.sessions.ensureSession("a");
  fx.nodes.outbox.post({ key: "go", threadId: "a", text: "Go on" });
  fx.nodes.scheduler.kick(fx.headId);
  await vi.waitFor(() => expect(next.ids()).toEqual([]), { timeout: 5000 });

  const sessionId = fx.records.getThread("a")?.sessionId;
  if (sessionId == null) throw new Error("no session");
  fx.fake.release({ sessionId });
  await vi.waitFor(() => expect(next.ids()).toEqual(["a"]), { timeout: 5000 });
  next.stop();
});

it("hides a thread below an archived one, and other projects' threads", async () => {
  await asking("a", "Which name?", 100);
  await asking("below", "Which port?", 200, "a");
  const next = await subscribe();
  const other = await subscribe({ projectId: "elsewhere" });
  expect(next.ids()).toEqual(["a", "below"]);
  expect(other.ids()).toEqual([]);

  fx.records.updateThread({ id: "a", patch: { archived: true } });
  await vi.waitFor(() => expect(next.ids()).toEqual([]));
  next.stop();
  other.stop();
});

const says = (text: string): ScriptedTurn => ({ steps: [{ kind: "text", text }], usage: null });

async function userSays(threadId: string, text: string) {
  const sent = await fx.nodes.outbox.deliver(threadId, {
    requestId: RequestIdSchema.parse(`r${(calls += 1)}`),
    parts: [{ type: "text", markdown: text }],
    whenBusy: "steer",
  });
  if (!sent.ok) throw new Error(sent.error.message);
}

const turnOf = (threadId: string) => fx.records.getThread(threadId)?.lastTurn;

it("shows a finished turn with its answer until the next one starts, also after a restart", async () => {
  const next = await subscribe();
  fx.fake.script([says("\n  Use port 80.\nIt is free."), HELD]);
  await userSays(fx.headId, "Which port?");
  await vi.waitFor(() =>
    expect(next.sent.at(-1)?.rows).toMatchObject([
      { group: "needs-you", threadId: fx.headId, meta: "Use port 80." },
    ]),
  );
  expect(fx.nodes.waits.isParked(fx.headId)).toBe(false);

  const { registry, nodes } = await fx.restart();
  // The fake reads the transcript of an attached session only.
  await nodes.sessions.ensureSession(fx.headId);
  const rows = await createReadModel({ ...fx, registry }).nextRows({});
  expect(rows).toMatchObject([{ threadId: fx.headId, meta: "Use port 80." }]);

  await userSays(fx.headId, "And the name?");
  await vi.waitFor(() => expect(next.ids()).toEqual([]));
  await fx.nodes.sessions.stopRun(fx.headId);
  await vi.waitFor(() => expect(turnOf(fx.headId)?.state.kind).toBe("aborted"));
  expect(await createReadModel(fx).nextRows({})).toEqual([]);
  next.stop();
});

it("does not show a lead's turn that a node's message started", async () => {
  fx.fake.script([says("Noted.")]);
  fx.nodes.outbox.post({ key: "report:x", threadId: fx.headId, text: "Done" });
  fx.nodes.scheduler.kick(fx.headId);
  await vi.waitFor(() => expect(turnOf(fx.headId)?.state.kind).toBe("completed"));
  expect(await createReadModel(fx).nextRows({})).toEqual([]);
});

it("shows the question, not the finished turn, while a card is open", async () => {
  await userSays(fx.headId, "Hi");
  await vi.waitFor(() => expect(turnOf(fx.headId)?.state.kind).toBe("completed"));
  await call(fx.headId, "ask_user", { question: "Which name?" });
  const rows = await createReadModel({ ...fx, waits: fx.nodes.waits }).nextRows({});
  expect(rows).toMatchObject([{ group: "needs-you", meta: "Which name?" }]);
});

it("puts a failed turn in its own group, with the first line of the reason", async () => {
  const at = { by: "user", state: { kind: "failed", message: "Overloaded\nretry" } } as const;
  fx.records.updateThread({ id: fx.headId, patch: { lastTurn: at } });
  const readModel = createReadModel(fx);
  expect(await readModel.nextRows({})).toMatchObject([{ group: "failed", meta: "Overloaded" }]);

  fx.records.updateTree({
    id: fx.headId,
    patch: { closed: { outcome: "done", reason: null, at: 1 } },
  });
  expect(await readModel.nextRows({})).toEqual([]);
});

it("keeps the row of a chat whose session file cannot be read, without its answer (F145)", async () => {
  fx.records.createThread({
    id: "other",
    treeId: fx.headId,
    parentId: fx.headId,
    kind: "fork",
    title: "other",
    mode: "discuss",
  });
  fx.fake.script([says("Fine."), says("Lost.")]);
  await userSays(fx.headId, "One?");
  await vi.waitFor(() => expect(turnOf(fx.headId)?.state.kind).toBe("completed"));
  await userSays("other", "Two?");
  await vi.waitFor(() => expect(turnOf("other")?.state.kind).toBe("completed"));

  const lost = fx.records.getThread("other")?.sessionId;
  const read = fx.fake.transcript.bind(fx.fake);
  const broken = vi.spyOn(fx.fake, "transcript").mockImplementation(async (args) => {
    if (args.sessionId === lost) throw new Error("session file version 99");
    return read(args);
  });
  const warn = vi.fn<(fields: object, message?: string) => void>();
  const readModel = createReadModel({ ...fx, log: { warn } });
  expect((await readModel.listChats({})).map(({ id }) => id).toSorted()).toEqual(
    [fx.headId, "other"].toSorted(),
  );
  expect(warn).not.toHaveBeenCalled();
  const metas = async () =>
    Object.fromEntries((await readModel.nextRows({})).map((row) => [row.threadId, row.meta]));
  expect(await metas()).toEqual({ [fx.headId]: "Fine.", other: "" });
  expect(await metas()).toEqual({ [fx.headId]: "Fine.", other: "" });
  expect(warn.mock.calls).toEqual([
    [{ err: expect.any(Error), threadId: "other" }, expect.any(String)],
  ]);

  broken.mockRestore();
  expect(await metas()).toEqual({ [fx.headId]: "Fine.", other: "Lost." });
});
