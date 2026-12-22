/** The Your-turn rows on the graph topic, over real nodes on the fake harness. */
import type { JsonObject } from "@pi-canopy/shared/json";
import { type ServerMessage, ServerMessageSchema } from "@pi-canopy/shared/sync/sync";
import { pino } from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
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
