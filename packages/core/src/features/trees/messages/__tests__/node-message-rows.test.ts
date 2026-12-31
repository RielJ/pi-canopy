/** What a node's transcript shows for canopy's messages, live and after a reload (F164). */
import { ListRowsQuerySchema } from "@pi-canopy/shared/threads/thread-routes";
import type { TranscriptRow } from "@pi-canopy/shared/transcript/transcript-rows";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EntryKeySchema, RequestIdSchema } from "@/features/harness/port/ids";
import { createTopicRegistry } from "@/features/sync/topics";
import { createReadModel } from "../../read-model/read-model";
import { listRows } from "../../read-model/rows";
import { createNodeFixture, type NodeFixture } from "../../sessions/__tests__/node-testing";
import { createBackgroundSources } from "../../sessions/background-sources";
import { registerThreadTopic } from "../../sync/thread-topic";
import { reviewText } from "../../review/review-text";
import { canopyNote, reportText } from "../node-texts";

let fx: NodeFixture;
let live: Map<string, TranscriptRow>;
let unsubscribe: () => void;

beforeEach(async () => {
  fx = await createNodeFixture();
  const { records, registry, nodes, log } = fx;
  const session = await nodes.sessions.ensureSession(fx.headId);
  if (!session.ok) throw new Error(session.error.message);
  const topics = createTopicRegistry();
  registerThreadTopic({
    topics,
    records,
    registry,
    readModel: createReadModel({
      records,
      registry,
      waits: nodes.waits,
      needsYou: nodes.needsYou,
    }),
    forkGroups: { of: async () => [] },
    sent: nodes.sent,
    sources: createBackgroundSources({ records, registry }),
    log,
    clock: () => fx.clock.now,
  });
  live = new Map();
  const started = topics.start({ topic: "thread", id: fx.headId }, (message) => {
    if (message.type !== "thread.rows") return;
    for (const key of message.remove) live.delete(key);
    for (const row of message.upsert) live.set(row.key, row);
  });
  if (started === undefined) throw new Error("no thread topic");
  unsubscribe = await started;
});

afterEach(async () => {
  unsubscribe();
  await fx.close();
});

const isInput = (row: TranscriptRow): boolean =>
  ["user", "pulled", "notice", "changedFiles", "reviewBatch"].includes(row.kind);

async function saved(threadId = fx.headId): Promise<TranscriptRow[]> {
  const { records, registry, nodes } = fx;
  const query = ListRowsQuerySchema.parse({});
  const page = await listRows({ records, registry, sent: nodes.sent, threadId, query });
  if (page.kind !== "page") throw new Error(page.kind);
  return page.rows.filter(isInput);
}

/** The saved rows, once the live ones have caught up; both must be the same. */
async function shown(count: number): Promise<TranscriptRow[]> {
  await vi.waitFor(async () => {
    expect(await saved()).toHaveLength(count);
    const rows = [...live.values()].filter(isInput).toSorted((a, b) => a.seq - b.seq);
    expect(rows).toEqual(await saved());
  });
  return saved();
}

async function type(text: string): Promise<void> {
  const requestId = RequestIdSchema.parse(`typed:${text}`);
  const sent = await fx.nodes.outbox.deliver(fx.headId, {
    requestId,
    parts: [{ type: "text", markdown: text }],
    whenBusy: "followUp",
  });
  expect(sent.ok).toBe(true);
}

const report = reportText(
  { id: "t-child", title: "Parser" },
  { result: "done", text: "It parses.", notChecked: [] },
);

it("shows a report as the child's, and the same text typed by the user as the user's", async () => {
  fx.nodes.outbox.post({ key: "report:1", threadId: fx.headId, text: report });
  await fx.nodes.outbox.flush(fx.headId);
  await shown(1);
  await type(report);
  expect(await shown(2)).toMatchObject([
    {
      kind: "pulled",
      via: "roll_up",
      fromThreadId: "t-child",
      title: "Parser",
      summary: "It parses.",
    },
    { kind: "user", parts: [{ type: "text", markdown: report }] },
  ]);
});

it("shows a note that went before the user's message apart from it", async () => {
  fx.nodes.outbox.postRider({ key: "r", threadId: fx.headId, text: canopyNote("You moved.") });
  await type("Go on");
  expect(await shown(2)).toMatchObject([
    { kind: "notice", notice: "custom", text: "Canopy told this node: You moved." },
    { kind: "user", parts: [{ type: "text", markdown: "Go on" }] },
  ]);
});

it("keeps a note back from a slash command, which it would turn into plain text", async () => {
  fx.fake.store.commands.add("plan-stop");
  fx.nodes.outbox.postRider({ key: "r", threadId: fx.headId, text: canopyNote("You moved.") });
  await type("/plan-stop all");
  await type("/skill:tdd fix it");
  await type("Go on");
  expect(await shown(3)).toMatchObject([
    { kind: "user", parts: [{ type: "text", markdown: "/skill:tdd fix it" }] },
    { kind: "notice", text: "Canopy told this node: You moved." },
    { kind: "user", parts: [{ type: "text", markdown: "Go on" }] },
  ]);
});

it("shows the files that changed as a row of their own, once, before the message", async () => {
  const { nodes, headId } = fx;
  const call = { kind: "read" as const, status: "done" as const, paths: ["README.md"] };
  nodes.reads.called(headId, call);
  await nodes.reads.riderFor(headId);
  nodes.reads.moved({ ownerId: headId, files: ["README.md", "other.ts"] });
  nodes.outbox.postRider({ key: "r", threadId: headId, text: canopyNote("You moved.") });
  await type("Go on");
  await type("And on");
  expect(await shown(4)).toMatchObject([
    { kind: "notice", text: "Canopy told this node: You moved." },
    { kind: "changedFiles", files: [{ path: "README.md" }] },
    { kind: "user", parts: [{ type: "text", markdown: "Go on" }] },
    { kind: "user", parts: [{ type: "text", markdown: "And on" }] },
  ]);
});

it("shows a sent review as its comments", async () => {
  const comments = [{ path: "a.ts", side: "new" as const, line: 2, quote: "b", text: "Name it." }];
  fx.nodes.outbox.post({ key: "review:1", threadId: fx.headId, text: reviewText(comments) });
  await fx.nodes.outbox.flush(fx.headId);
  expect(await shown(1)).toMatchObject([{ kind: "reviewBatch", comments }]);
});

it("shows each message on its own when several went in one turn", async () => {
  const { outbox } = fx.nodes;
  outbox.postRider({ key: "r", threadId: fx.headId, text: canopyNote("You moved.") });
  outbox.post({ key: "report:1", threadId: fx.headId, text: report });
  outbox.post({ key: "drop:1", threadId: fx.headId, text: canopyNote("One was dropped.\n") });
  outbox.post({ key: "report:2", threadId: fx.headId, text: `${report} Fast.` });
  await outbox.flush(fx.headId);
  expect(await shown(4)).toMatchObject([
    { kind: "notice", text: "Canopy told this node: You moved." },
    { kind: "pulled", summary: "It parses." },
    { kind: "notice", text: "Canopy told this node: One was dropped.\n", startsTurn: true },
    { kind: "pulled", summary: "It parses. Fast." },
  ]);
});

it("marks a note that starts a turn", async () => {
  fx.nodes.outbox.post({ key: "n", threadId: fx.headId, text: canopyNote("Report now.") });
  await fx.nodes.outbox.flush(fx.headId);
  expect(await shown(1)).toMatchObject([{ kind: "notice", startsTurn: true }]);
});

it("keeps the user's message when nothing is on record for its entry", async () => {
  fx.nodes.outbox.post({ key: "report:1", threadId: fx.headId, text: report });
  await fx.nodes.outbox.flush(fx.headId);
  await shown(1);
  fx.store.db.exec("DELETE FROM node_messages");
  expect(await saved()).toMatchObject([{ kind: "user" }]);
});

it("does not claim an entry whose text is not the one that was sent", () => {
  const { sent } = fx.nodes;
  const message = { threadId: fx.headId, requestId: "x" };
  sent.record({
    ...message,
    parts: [{ type: "text", markdown: report }],
    lead: undefined,
    isCanopy: true,
    joined: [],
  });
  const typed = {
    kind: "user" as const,
    key: EntryKeySchema.parse("k1"),
    parts: [{ type: "text" as const, markdown: "[canopy] typed" }],
  };
  sent.claim({ ...message, entry: typed });
  expect(sent.viewOf(fx.headId, typed)).toBeUndefined();
});
