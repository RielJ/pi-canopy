/**
 * The `graph` topic over real records in a temp `canopy.sqlite` and the fake harness. Every message
 * parses with the shared schema.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectId } from "@pi-canopy/shared/keys";
import {
  type GraphTopic,
  type ServerMessage,
  ServerMessageSchema,
} from "@pi-canopy/shared/sync/sync";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import { RequestIdSchema, type SessionId } from "@/features/harness/port/ids";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { openStore, type Store } from "@/features/store/store";
import { createTopicRegistry, type TopicRegistry } from "@/features/sync/topics";
import { createReadModel } from "../../read-model/read-model";
import { createThreadRecords, type ThreadRecords } from "../../records/thread-records";
import { COMMAND_WAIT_MS } from "../../sessions/node-sessions";
import { registerGraphTopic } from "../graph-topic";

const REPO = { path: "/repo", baseBranch: "main", baseSha: "abc1234def" };

let dir: string;
let store: Store;
let records: ThreadRecords;
let fake: FakeHarness;
let topics: TopicRegistry;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "canopy-graph-topic-"));
  store = await openStore({ path: join(dir, "canopy.sqlite") });
  records = createThreadRecords({ store });
  fake = new FakeHarness();
  const registry = createHarnessRegistry([{ harness: fake }]);
  await registry.checkHealth("pi");
  topics = createTopicRegistry();
  registerGraphTopic({
    topics,
    records,
    registry,
    readModel: createReadModel({ records, registry }),
    log: pino({ level: "silent" }),
  });
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

async function startSession(): Promise<SessionId> {
  const started = await fake.start({
    cwd: dir,
    systemPrompt: "",
    tools: [],
    guard: { folder: dir, writes: true },
    process: "shared",
  });
  if (!started.ok) throw new Error("fake start failed");
  return started.value;
}

function createRoot(args: { id: string; projectId?: string; sessionId?: SessionId }) {
  const projectId: ProjectId | null = args.projectId ?? null;
  return records.createTree({
    tree: { harness: "pi", projectId, repo: REPO, title: `Root ${args.id}` },
    head: {
      id: args.id,
      title: "Head",
      mode: "discuss",
      ...(args.sessionId === undefined ? {} : { sessionId: args.sessionId }),
    },
  });
}

/** Lets the fake's turn and the topic's serial updates run. */
async function settle() {
  for (let round = 0; round < 20; round += 1) await new Promise((r) => setTimeout(r, 0));
}

async function subscribe(params: Omit<GraphTopic, "topic">) {
  const messages: ServerMessage[] = [];
  const started = topics.start({ topic: "graph", ...params }, (message) => {
    messages.push(ServerMessageSchema.parse(message));
  });
  if (started === undefined) throw new Error("graph topic not registered");
  const stop = await started;
  const of = <T extends ServerMessage["type"]>(type: T) =>
    messages.filter(
      (message): message is Extract<ServerMessage, { type: T }> => message.type === type,
    );
  return { messages, of, stop };
}

describe("graph topic", () => {
  it("starts with a reset tree.patch and a reset trees.patch for the roots in scope", async () => {
    createRoot({ id: "a", projectId: "p1" });
    records.createThread({
      id: "a-child",
      treeId: "a",
      parentId: "a",
      kind: "fork",
      title: "Child",
      mode: "build",
      dependsOn: [],
    });
    createRoot({ id: "b", projectId: "p2" });

    const graph = await subscribe({ projectId: "p1" });
    expect(graph.messages.map((message) => message.type)).toEqual([
      "tree.patch",
      "trees.patch",
      "next.rows",
    ]);
    const [patch] = graph.of("tree.patch");
    expect(patch).toMatchObject({ reset: true, removeNodeIds: [], removeEdgeIds: [] });
    expect(patch?.upsertNodes.map((node) => node.id).sort()).toEqual(["a", "a-child"]);
    expect(patch?.upsertEdges).toEqual([
      { id: "parent:a:a-child", kind: "parent", source: "a", target: "a-child" },
    ]);
    expect(graph.of("trees.patch")[0]).toMatchObject({ reset: true, upsert: [{ id: "a" }] });
    graph.stop();
  });

  it("follows the sessions a session started, also when it shows that session alone", async () => {
    createRoot({ id: "a", projectId: "p1" });
    const lastTurn = { by: "user", state: { kind: "completed", endedAt: 1 } } as const;
    records.updateThread({ id: "a", patch: { lastTurn } });
    const alone = await subscribe({ rootId: "a" });
    const project = await subscribe({ projectId: "p1" });
    const shown = ({ of }: typeof alone) => {
      const nodes = of("tree.patch").flatMap(({ upsertNodes }) => upsertNodes);
      return {
        status: nodes.findLast(({ id }) => id === "a")?.status.kind,
        rows: of("next.rows")
          .at(-1)
          ?.rows.filter(({ threadId }) => threadId === "a").length,
      };
    };
    const expectBoth = async (expected: ReturnType<typeof shown>) => {
      await settle();
      expect(shown(alone)).toEqual(expected);
      expect(shown(project)).toEqual(expected);
    };
    const WAITING = { status: "waiting", rows: 0 } as const;
    const YOUR_TURN = { status: "needs_you", rows: 1 } as const;
    const closed = { outcome: "done", reason: null, at: 1 } as const;

    records.createTree({
      tree: { harness: "pi", projectId: "p1", repo: REPO, title: "B", driverId: "a" },
      head: { id: "b", title: "B", mode: "discuss" },
    });
    await expectBoth(WAITING);
    records.updateTree({ id: "b", patch: { closed } });
    await expectBoth(YOUR_TURN);
    records.updateTree({ id: "b", patch: { closed: null } });
    await expectBoth(WAITING);
    records.updateThread({ id: "b", patch: { archived: true } });
    await expectBoth(YOUR_TURN);
    records.updateThread({ id: "b", patch: { archived: false } });
    await expectBoth(WAITING);
    records.deleteThreads({ treeId: "b", ids: ["b"] });
    await expectBoth(YOUR_TURN);
    alone.stop();
    project.stop();
  });

  it("sends a new thread as a node and edge upsert, and its root's new count", async () => {
    createRoot({ id: "a" });
    const graph = await subscribe({ rootId: "a" });
    expect(graph.of("tree.patch")[0]?.rootId).toBe("a");

    records.createThread({
      id: "a-side",
      treeId: "a",
      parentId: "a",
      kind: "side_quest",
      title: "Side",
      mode: "discuss",
    });
    records.updateThread({ id: "a-side", patch: { dependsOn: ["a"] } });
    await settle();

    const upserts = graph.of("tree.patch").slice(1);
    expect(upserts.every((patch) => !patch.reset && patch.rootId === "a")).toBe(true);
    expect(upserts.flatMap((patch) => patch.upsertNodes.map((node) => node.id))).toContain(
      "a-side",
    );
    expect(upserts.flatMap((patch) => patch.upsertEdges.map((edge) => edge.id))).toEqual([
      "parent:a:a-side",
      "dependency:a:a-side",
    ]);
    expect(graph.of("trees.patch").at(-1)).toMatchObject({
      reset: false,
      upsert: [{ id: "a", threadCount: 2 }],
    });

    records.updateThread({ id: "a-side", patch: { needs: { a: "the plan" } } });
    await settle();
    expect(graph.of("tree.patch").at(-1)?.upsertEdges).toMatchObject([
      { id: "dependency:a:a-side", need: "the plan" },
    ]);
    graph.stop();
  });

  it("names no root in a project topic's patches, so the client gives them to the project's graph", async () => {
    createRoot({ id: "a", projectId: "p1" });
    const graph = await subscribe({ projectId: "p1" });

    records.updateThread({ id: "a", patch: { title: "Renamed" } });
    await settle();
    createRoot({ id: "b", projectId: "p1" });
    await settle();

    const patches = graph.of("tree.patch").slice(1);
    expect(patches.flatMap((patch) => patch.upsertNodes.map((node) => node.id))).toEqual([
      "a",
      "b",
    ]);
    expect(patches.map((patch) => patch.rootId)).toEqual([undefined, undefined]);
    graph.stop();
  });

  it("upserts a node when its session's activity changes its status", async () => {
    const sessionId = await startSession();
    createRoot({ id: "a", sessionId });
    const graph = await subscribe({ rootId: "a" });
    expect(graph.of("tree.patch")[0]?.upsertNodes[0]?.status).toEqual({ kind: "idle" });

    fake.script([{ steps: [{ kind: "hold" }], usage: null }]);
    await fake.deliver({
      sessionId,
      requestId: RequestIdSchema.parse("r1"),
      parts: [{ type: "text", markdown: "hi" }],
      whenBusy: "followUp",
    });
    await settle();
    const statuses = () =>
      graph
        .of("tree.patch")
        .slice(1)
        .flatMap((patch) => patch.upsertNodes.map((node) => node.status.kind));
    expect(statuses()).toEqual(["discussing"]);

    fake.release({ sessionId });
    await settle();
    expect(statuses()).toEqual(["discussing", "idle"]);
    graph.stop();
  });

  it("shows a node that waits for its command, until the command ends or ran for an hour", async () => {
    const sessionId = await startSession();
    createRoot({ id: "a", sessionId });
    const graph = await subscribe({ rootId: "a" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
      const patches = () => graph.of("tree.patch").slice(1);
      const statuses = () =>
        patches().flatMap((patch) => patch.upsertNodes.map((node) => node.status.kind));
      fake.script([{ steps: [{ kind: "hold" }], usage: null }]);
      await fake.deliver({
        sessionId,
        requestId: RequestIdSchema.parse("r1"),
        parts: [{ type: "text", markdown: "hi" }],
        whenBusy: "followUp",
      });
      await pass(100);
      const before = patches().length;
      fake.setCommandAges({ sessionId, ages: [0] });
      await pass(100);
      expect(patches()).toHaveLength(before);
      fake.release({ sessionId });
      await pass(100);
      expect(statuses()).toEqual(["discussing", "waiting_on_command"]);
      fake.setCommandAges({ sessionId, ages: [] });
      await pass(100);
      expect(statuses().slice(2)).toEqual(["idle"]);

      fake.setCommandAges({ sessionId, ages: [1000] });
      await pass(COMMAND_WAIT_MS - 2000);
      expect(statuses().slice(3)).toEqual(["waiting_on_command"]);
      // Nothing else happens in the session.
      await pass(1500);
      expect(statuses().slice(4)).toEqual(["idle"]);
    } finally {
      vi.useRealTimers();
      graph.stop();
    }
  });

  it("shows a background run on its node while a member runs", async () => {
    const sessionId = await startSession();
    createRoot({ id: "a", sessionId });
    const graph = await subscribe({ rootId: "a" });
    const badges = () => graph.of("tree.patch").at(-1)?.upsertNodes[0]?.backgroundRuns;

    const step = { kind: "background", runId: "bg-1", runKind: "plan", label: "Plan" } as const;
    fake.script([{ steps: [step, { kind: "text", text: "started" }], usage: null }]);
    await fake.deliver({
      sessionId,
      requestId: RequestIdSchema.parse("r1"),
      parts: [{ type: "text", markdown: "plan" }],
      whenBusy: "followUp",
    });
    await settle();
    expect(badges()).toEqual([{ runId: "bg-1", kind: "plan", finished: 0, total: 1 }]);

    fake.finishBackground({ sessionId, runId: "bg-1" });
    await settle();
    expect(badges()).toBeUndefined();
    graph.stop();
  });

  it("sends a root title change as a trees.patch upsert and nothing for an unseen root", async () => {
    createRoot({ id: "a", projectId: "p1" });
    createRoot({ id: "b", projectId: "p2" });
    const graph = await subscribe({ projectId: "p1" });
    const count = graph.messages.length;

    records.updateTree({ id: "b", patch: { title: "Elsewhere" } });
    records.updateTree({ id: "a", patch: { title: "Renamed" } });
    await settle();

    expect(graph.messages.slice(count)).toEqual([
      expect.objectContaining({
        type: "trees.patch",
        reset: false,
        upsert: [expect.objectContaining({ id: "a", title: "Renamed" })],
        remove: [],
      }),
    ]);
    graph.stop();
  });

  it("stops sending after unsubscribe", async () => {
    createRoot({ id: "a" });
    const graph = await subscribe({});
    graph.stop();
    const count = graph.messages.length;
    records.updateTree({ id: "a", patch: { title: "Renamed" } });
    await settle();
    expect(graph.messages).toHaveLength(count);
  });
});
