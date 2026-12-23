/**
 * The `thread` topic over real records in a temp `canopy.sqlite` and the fake harness. A replica
 * applies what a subscriber receives, and the test compares it with the rows route's view of the
 * same transcript.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ServerMessage, ServerMessageSchema } from "@pi-canopy/shared/sync/sync";
import type { TranscriptRow } from "@pi-canopy/shared/transcript/transcript-rows";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import { RequestIdSchema, type SessionId } from "@/features/harness/port/ids";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { openStore, type Store } from "@/features/store/store";
import { createTopicRegistry, type TopicRegistry } from "@/features/sync/topics";
import type { Schedule } from "@/features/transcript/live-stream";
import { rowsFromEntries } from "@/features/transcript/rows-from-entries";
import { createAskStore } from "../../asks/ask-store";
import { type CardStore, createCardStore } from "../../cards/card-store";
import { createNodeWaits } from "../../cards/node-waits";
import { createNeedsYou } from "../../needs-you/needs-you";
import { createReadModel } from "../../read-model/read-model";
import { createThreadRecords, type ThreadRecords } from "../../records/thread-records";
import { createSentMessages } from "../../messages/sent-messages";
import { createBackgroundSources } from "../../sessions/background-sources";
import { registerThreadTopic } from "../thread-topic";

const REPO = { path: "/repo", baseBranch: "main", baseSha: "abc1234def" };
const THREAD = "t-root";

/** Coalesced deltas go out on the next microtask, so tests never wait on real time. */
const microtaskSchedule: Schedule = (callback) => {
  let cancelled = false;
  queueMicrotask(() => {
    if (!cancelled) callback();
  });
  return () => {
    cancelled = true;
  };
};

let dir: string;
let store: Store;
let records: ThreadRecords;
let fake: FakeHarness;
let topics: TopicRegistry;
let cards: CardStore;
let now: number;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "canopy-thread-topic-"));
  store = await openStore({ path: join(dir, "canopy.sqlite") });
  records = createThreadRecords({ store });
  await serve(new FakeHarness());
});

/** The server's side of the topic over `harness`. */
async function serve(harness: FakeHarness): Promise<void> {
  fake = harness;
  const registry = createHarnessRegistry([{ harness: fake }]);
  await registry.checkHealth("pi");
  topics = createTopicRegistry();
  now = 10_000;
  cards = createCardStore({ store, records, now: () => now });
  const asks = createAskStore({ store, records });
  registerThreadTopic({
    topics,
    records,
    registry,
    readModel: createReadModel({
      records,
      registry,
      waits: createNodeWaits({ records, cards, asks }),
      needsYou: createNeedsYou({ records, cards, asks }),
    }),
    // The cards have their own test: `forks/__tests__/fork-groups.test.ts`.
    forkGroups: { of: async () => [] },
    sent: createSentMessages({ store }),
    sources: createBackgroundSources({ records, registry }),
    log: pino({ level: "silent" }),
    clock: () => now,
    schedule: microtaskSchedule,
  });
}

/** The server restarted, and nothing took the sessions back yet. */
const restart = () => serve(new FakeHarness({ store: fake.store }));

/** What `ensureSession` does for the first message after a restart. */
async function takeBack(sessionId: SessionId): Promise<void> {
  const guard = { folder: dir, writes: true };
  await fake.attach({ sessionId, tools: [], guard, process: "shared" });
  records.touch(THREAD);
}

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

function createThread(sessionId: SessionId | null) {
  records.createTree({
    tree: { harness: "pi", projectId: null, repo: REPO, title: "Root" },
    head: { id: THREAD, title: "Plan the port", mode: "discuss", sessionId },
  });
}

let request = 0;
async function deliver(sessionId: SessionId, text: string) {
  request += 1;
  const delivered = await fake.deliver({
    sessionId,
    requestId: RequestIdSchema.parse(`r${request}`),
    parts: [{ type: "text", markdown: text }],
    whenBusy: "followUp",
  });
  expect(delivered.ok).toBe(true);
}

/** Lets the fake's microtask-driven turn and the topic's serial updates run. */
async function settle() {
  for (let round = 0; round < 20; round += 1) await new Promise((r) => setTimeout(r, 0));
}

/** A subscriber: every message it got, parsed with the shared schema, and its rows by key. */
class Client {
  readonly messages: ServerMessage[] = [];
  readonly rows = new Map<string, TranscriptRow>();

  receive = (message: ServerMessage): void => {
    this.messages.push(ServerMessageSchema.parse(message));
    if (message.type === "thread.snapshot") {
      this.rows.clear();
      for (const row of message.rows) this.rows.set(row.key, row);
    }
    if (message.type === "thread.rows") {
      for (const key of message.remove) this.rows.delete(key);
      for (const row of message.upsert) this.rows.set(row.key, row);
    }
  };

  of<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.messages.filter(
      (message): message is Extract<ServerMessage, { type: T }> => message.type === type,
    );
  }

  /** Rows as the screen orders them, reduced to what identifies them. */
  shape() {
    return [...this.rows.values()]
      .sort((a, b) => a.seq - b.seq)
      .map((row) => ({ key: row.key, seq: row.seq, kind: row.kind }));
  }
}

async function subscribe(): Promise<{ client: Client; stop: () => void }> {
  const client = new Client();
  const started = topics.start({ topic: "thread", id: THREAD }, client.receive);
  if (started === undefined) throw new Error("thread topic not registered");
  const stop = await started;
  return { client, stop };
}

/** What the rows route shows for the session now. */
async function savedShape(sessionId: SessionId) {
  const entries = await fake.transcript({ sessionId });
  if (!entries.ok) throw new Error("no transcript");
  return rowsFromEntries({ entries: entries.value, capabilities: capabilitiesOf() }).map((row) => ({
    key: row.key,
    seq: row.seq,
    kind: row.kind,
  }));
}

function capabilitiesOf() {
  const registry = createHarnessRegistry([{ harness: fake }]);
  const capabilities = registry.capabilities("pi");
  if (!capabilities.ok) throw new Error("no capabilities");
  return capabilities.value;
}

describe("thread topic", () => {
  it("sends a snapshot of the header, default composer and the transcript's rows", async () => {
    const sessionId = await startSession();
    createThread(sessionId);
    fake.script([{ steps: [{ kind: "text", text: "Hello" }], usage: null }]);
    await deliver(sessionId, "hi");
    await settle();

    const { client, stop } = await subscribe();
    const [snapshot] = client.messages;
    expect(snapshot).toMatchObject({
      type: "thread.snapshot",
      id: THREAD,
      header: { id: THREAD, title: "Plan the port" },
      composer: { running: false, banner: null, settings: { model: null, needsYouMode: "text" } },
      more: false,
      cards: [],
      forks: [],
      plans: [],
    });
    expect(client.shape()).toEqual(await savedShape(sessionId));
    expect(client.shape().map((row) => row.kind)).toEqual(["user", "assistant"]);
    stop();
  });

  it("shows a session no one took back after a restart, and follows it from then on", async () => {
    const sessionId = await startSession();
    createThread(sessionId);
    fake.script([{ steps: [{ kind: "text", text: "Hello" }], usage: null }]);
    await deliver(sessionId, "hi");
    await settle();
    await restart();

    const { client, stop } = await subscribe();
    expect(client.shape().map((row) => row.kind)).toEqual(["user", "assistant"]);
    expect(fake.subscribe({ sessionId, listener: () => {} }).ok).toBe(false);
    await takeBack(sessionId);
    await settle();
    // Nothing changed, so the rows are not sent twice.
    expect(client.of("thread.snapshot")).toHaveLength(1);
    expect(client.of("thread.rows")).toEqual([]);

    fake.script([{ steps: [{ kind: "text", text: "Again" }], usage: null }]);
    await deliver(sessionId, "more");
    await settle();
    expect(client.shape()).toEqual(await savedShape(sessionId));
    expect(client.shape().map((row) => row.kind)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    stop();
  });

  it("sends the open cards, the ones that open later, and the keys of the answered ones", async () => {
    createThread(null);
    const open = (sourceKey: string) => {
      const id = cards.open({
        threadId: THREAD,
        sourceKey,
        content: { kind: "prompt", origin: "canopy", prompt: { kind: "input", title: sourceKey } },
        purpose: { kind: "askUser", callKey: sourceKey, question: sourceKey },
      });
      if (id === undefined) throw new Error("card not opened");
      return id;
    };
    const first = open("one?");
    const { client, stop } = await subscribe();
    expect(client.of("thread.snapshot")[0]?.cards).toMatchObject([{ id: first }]);
    expect(client.of("thread.snapshot")[0]?.header.status).toEqual({
      kind: "needs_you",
      cause: "ask_user",
    });
    const second = open("two?");
    await settle();
    const answer = { kind: "text", text: "yes" } as const;
    cards.answer({ id: first, answer, delivery: "queued", from: THREAD });
    await settle();
    expect(client.of("thread.cards")).toMatchObject([
      { upsert: [{ id: second }], remove: [] },
      { upsert: [], remove: [`card:${first}`] },
    ]);
    stop();
  });

  it("sends the Needs-you view after the snapshot and when a card below opens or closes", async () => {
    createThread(null);
    records.createThread({
      id: "t-child",
      treeId: THREAD,
      parentId: THREAD,
      kind: "side_quest",
      title: "Child",
      mode: "discuss",
    });
    const { client, stop } = await subscribe();
    expect(client.messages.map(({ type }) => type)).toEqual(["thread.snapshot", "thread.needsYou"]);
    const id = cards.open({
      threadId: "t-child",
      sourceKey: "one",
      content: { kind: "prompt", origin: "canopy", prompt: { kind: "input", title: "one?" } },
      purpose: { kind: "askUser", callKey: "one", question: "one?" },
    });
    if (id === undefined) throw new Error("card not opened");
    await settle();
    const answer = { kind: "text", text: "yes" } as const;
    cards.answer({ id, answer, delivery: "queued", from: "t-child" });
    await settle();
    // A write that leaves the view as it was sends nothing.
    records.touch("t-child");
    await settle();
    expect(client.of("thread.needsYou").map(({ view }) => view)).toMatchObject([
      { open: [], answered: [] },
      { open: [{ node: { threadId: "t-child" }, card: { id } }], answered: [] },
      { open: [], answered: [{ card: { id }, answer: { text: "yes" } }] },
    ]);
    expect(client.of("thread.cards")).toEqual([]);
    stop();
  });

  it("streams a turn as rows whose seqs match the saved transcript, with the turn's duration", async () => {
    const sessionId = await startSession();
    createThread(sessionId);
    const { client, stop } = await subscribe();
    expect(client.rows.size).toBe(0);

    fake.script([
      {
        steps: [
          { kind: "text", text: "Hello" },
          { kind: "hold" },
          { kind: "text", text: " again" },
        ],
        usage: { model: "fake", input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
      },
    ]);
    await deliver(sessionId, "hi");
    await settle();
    expect(client.of("thread.composer").at(-1)?.composer.running).toBe(true);
    expect([...client.rows.values()].some((row) => row.kind === "live")).toBe(true);

    now += 1_500;
    fake.release({ sessionId });
    await settle();

    expect(client.shape()).toEqual(await savedShape(sessionId));
    const reply = [...client.rows.values()].find((row) => row.kind === "assistant");
    expect(reply).toMatchObject({ turnEnd: true, durationMs: 1_500 });
    expect(client.of("thread.composer").at(-1)?.composer.running).toBe(false);
    expect(client.of("thread.stream").length + client.of("thread.rows").length).toBeGreaterThan(0);
    stop();
  });

  it.each([
    ["before the transcript read", true],
    ["after the transcript read", false],
  ])("holds an event that lands %s until the snapshot is out", async (_when, beforeRead) => {
    const sessionId = await startSession();
    createThread(sessionId);
    fake.script([
      {
        steps: [{ kind: "text", text: "One" }, { kind: "hold" }, { kind: "text", text: "Two" }],
        usage: null,
      },
    ]);
    await deliver(sessionId, "hi");
    await settle();

    // The held turn finishes while the topic is reading the transcript.
    const read = fake.transcript.bind(fake);
    vi.spyOn(fake, "transcript").mockImplementation(async (args) => {
      if (beforeRead) {
        fake.release({ sessionId });
        await settle();
        return read(args);
      }
      const entries = await read(args);
      fake.release({ sessionId });
      await settle();
      return entries;
    });

    const { client, stop } = await subscribe();
    expect(client.messages[0]?.type).toBe("thread.snapshot");
    await settle();
    vi.restoreAllMocks();

    expect(client.shape()).toEqual(await savedShape(sessionId));
    expect([...client.rows.values()].some((row) => row.kind === "live")).toBe(false);
    stop();
  });

  it("pushes thread.header when the title is written", async () => {
    createThread(await startSession());
    const { client, stop } = await subscribe();
    records.updateThread({ id: THREAD, patch: { title: "Renamed" } });
    await settle();
    expect(client.of("thread.header").map((message) => message.header.title)).toEqual(["Renamed"]);

    // A write that leaves the header as it was sends nothing.
    records.updateThread({ id: THREAD, patch: { messageCount: 0 } });
    await settle();
    expect(client.of("thread.header")).toHaveLength(1);
    stop();
  });

  it("gives a second subscriber the same snapshot", async () => {
    const sessionId = await startSession();
    createThread(sessionId);
    fake.script([{ steps: [{ kind: "text", text: "Hello" }], usage: null }]);
    await deliver(sessionId, "hi");
    await settle();

    const first = await subscribe();
    const second = await subscribe();
    expect(second.client.messages).toEqual(first.client.messages);
    first.stop();
    second.stop();
  });

  it("joins a session that starts after the subscribe", async () => {
    createThread(null);
    const { client, stop } = await subscribe();
    expect(client.of("thread.snapshot")[0]?.rows).toEqual([]);

    const sessionId = await startSession();
    fake.script([{ steps: [{ kind: "text", text: "Hello" }], usage: null }]);
    records.updateThread({ id: THREAD, patch: { sessionId } });
    await settle();
    await deliver(sessionId, "hi");
    await settle();
    expect(client.shape()).toEqual(await savedShape(sessionId));
    stop();
  });

  it("follows the thread to another session with a new snapshot", async () => {
    const before = await startSession();
    createThread(before);
    fake.script([{ steps: [{ kind: "text", text: "Reading" }], usage: null }]);
    await deliver(before, "look");
    await settle();
    const { client, stop } = await subscribe();

    const after = await startSession();
    fake.script([{ steps: [{ kind: "text", text: "Moved" }], usage: null }]);
    await deliver(after, "you moved");
    await settle();
    records.updateThread({ id: THREAD, patch: { sessionId: after } });
    await settle();
    expect(client.of("thread.snapshot")).toHaveLength(2);
    expect(client.shape()).toEqual(await savedShape(after));

    fake.script([{ steps: [{ kind: "text", text: "Wrote it" }], usage: null }]);
    await deliver(after, "go on");
    await settle();
    expect(client.shape()).toEqual(await savedShape(after));

    const count = client.messages.length;
    await deliver(before, "nobody listens here");
    await settle();
    expect(client.messages).toHaveLength(count);
    stop();
  });

  it("stops sending after unsubscribe", async () => {
    const sessionId = await startSession();
    createThread(sessionId);
    const { client, stop } = await subscribe();
    stop();
    const count = client.messages.length;
    await deliver(sessionId, "hi");
    records.updateThread({ id: THREAD, patch: { title: "Renamed" } });
    await settle();
    expect(client.messages).toHaveLength(count);
  });
});
