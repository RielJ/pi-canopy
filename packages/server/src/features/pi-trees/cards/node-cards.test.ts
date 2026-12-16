import { randomUUID } from "node:crypto";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import type { CardAnswer } from "@pi-canopy/shared/engine/cards";
import { deniedText } from "@pi-canopy/shared/threads/approval";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cards } from "@/features/engine/cards/cards";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { childKey, PiChildDocs, WAVE_CAP } from "../children/children";
import type { PiNodeId } from "../ids";
import { TreeRows } from "../tree-rows";
import { sqliteTreeStore } from "../tree-store-sqlite";
import { ABORTED_TEXT, callDetail, NodeCards, parkedText } from "./node-cards";

const HOLD_MS = 1_000;

let store: Store;
let rows: TreeRows;
let cards: Cards;
let nodeCards: NodeCards;
let park: ReturnType<typeof vi.fn<(nodeId: string) => void>>;
let headId: PiNodeId;
let nodeId: string;

beforeEach(async () => {
  vi.useFakeTimers();
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
  cards = new Cards({
    store,
    log: { warn: () => {} },
    holdMs: { terminal: HOLD_MS, node: HOLD_MS },
  });
  park = vi.fn<(nodeId: string) => void>();
  // The runtime's row rule: a node with an open card reads as waiting.
  const refresh = (id: string) =>
    rows.setStatus(id, cards.openFor(id).length > 0 ? "waiting" : "running");
  nodeCards = new NodeCards({
    cards,
    rows,
    tree: sqliteTreeStore({ store, rows, now: () => 1 }),
    nodes: () => ({ park, refresh }),
    hosts: async () => ({ hostFor: () => undefined }),
    now: () => 5,
  });
  const { tree, root } = rows.createTree({
    projectId: "p1",
    engine: "pi",
    title: "Tree",
    root: { role: "feature_head", title: "Head", cwd: "/repo" },
  });
  headId = root.id;
  const [child] = rows.addNodes(tree.id, [
    { parentId: root.id, role: "feature_build", title: "Build", cwd: "/repo/wt" },
  ]);
  if (child === undefined) throw new Error("child not added");
  nodeId = child.id;
  rows.setStatus(nodeId, "running");
});

afterEach(() => {
  vi.useRealTimers();
  store.close();
});

const write = (toolCallId: string, path = "/tmp/out.txt") => ({
  sessionKey: nodeId,
  hook: "approval" as const,
  toolName: "write",
  toolCallId,
  reason: `writes ${path}, outside the node's worktree`,
  input: { path, content: "x" },
});
const never = () => new AbortController().signal;
const answer = (id: number, value: CardAnswer) =>
  cards.answer(id, { requestId: RequestIdSchema.parse(randomUUID()), answer: value });

/** Lets `approve` store its card, then returns it. */
async function openCard() {
  await vi.waitFor(() => expect(nodeCards.open(nodeId)).toHaveLength(1));
  const [card] = nodeCards.open(nodeId);
  if (card === undefined) throw new Error("no open card");
  return card;
}

const Outbox = z.array(z.object({ request_id: z.string(), kind: z.string(), payload: z.string() }));
const outbox = () =>
  Outbox.parse(store.db.prepare("SELECT request_id, kind, payload FROM outbox").all());

describe("node cards", () => {
  it("runs a call the user approves within the hold, and shows the node waiting meanwhile", async () => {
    const reply = nodeCards.approve(write("c1"), never());
    const card = await openCard();
    expect(card).toMatchObject({
      owner: { type: "node", treeId: headId, nodeId },
      prompt: {
        kind: "approval",
        request: { callId: "c1", tool: "write", detail: "/tmp/out.txt" },
      },
    });
    expect(rows.node(nodeId)?.status).toBe("waiting");

    await answer(card.id, { kind: "approval", approve: true });

    expect(await reply).toEqual({ approved: true });
    expect(rows.node(nodeId)?.status).toBe("running");
    expect(park).not.toHaveBeenCalled();
  });

  it("tells the agent when the user denies or rejects", async () => {
    for (const value of [{ kind: "approval", approve: false }, { kind: "reject" }] as const) {
      const call = write(`c-${value.kind}`);
      const reply = nodeCards.approve(call, never());
      await answer((await openCard()).id, value);
      expect(await reply).toEqual({ approved: false, blockReason: deniedText(call.reason) });
    }
  });

  it("parks past the hold, resumes with a late approval, and lets the retry through once", async () => {
    const reply = nodeCards.approve(write("c1"), never());
    const card = await openCard();
    await vi.advanceTimersByTimeAsync(HOLD_MS);

    expect(await reply).toEqual({ approved: false, blockReason: parkedText(card.id) });
    expect(park).toHaveBeenCalledWith(nodeId);
    expect(nodeCards.open(nodeId).map(({ id }) => id)).toEqual([card.id]);

    const late = await answer(card.id, { kind: "approval", approve: true });
    expect(late.deliveredLive).toBe(false);
    const [resume] = outbox();
    expect(resume).toMatchObject({ request_id: `card:${card.id}:resume`, kind: "prompt" });
    expect(JSON.parse(resume?.payload ?? "{}")).toMatchObject({
      whenBusy: "followUp",
      text: expect.stringContaining(`card #${card.id}`),
    });

    // The model retries the same call: it runs without a card, once.
    expect(await nodeCards.approve(write("c2"), never())).toEqual({ approved: true });
    expect(nodeCards.open(nodeId)).toEqual([]);
    const again = nodeCards.approve(write("c3"), never());
    await openCard();
    expect(nodeCards.open(nodeId)).toHaveLength(1);
    await answer((await openCard()).id, { kind: "reject" });
    expect((await again).approved).toBe(false);
  });

  it("does not let a late approval through for a different target", async () => {
    const reply = nodeCards.approve(write("c1", "/tmp/a"), never());
    const card = await openCard();
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    await reply;
    await answer(card.id, { kind: "approval", approve: true });

    const other = nodeCards.approve(write("c2", "/tmp/b"), never());
    await openCard();
    expect(nodeCards.open(nodeId)).toHaveLength(1);
    await answer((await openCard()).id, { kind: "reject" });
    expect((await other).approved).toBe(false);
  });

  it("covers the tree's later calls of a tool once the user grants it", async () => {
    const reply = nodeCards.approve(write("c1"), never());
    await answer((await openCard()).id, { kind: "approval", approve: true, grant: "15m" });
    expect(await reply).toEqual({ approved: true });

    const head = { ...write("c2", "/tmp/other"), sessionKey: headId };
    expect(await nodeCards.approve(head, never())).toEqual({ approved: true });
    expect(cards.openFor(headId)).toEqual([]);
  });

  it("answers from the thread page: a grant also answers the tree's other cards on that tool", async () => {
    const first = nodeCards.approve(write("c1"), never());
    const card = await openCard();
    const onHead = nodeCards.approve({ ...write("c2", "/tmp/h"), sessionKey: headId }, never());
    await vi.waitFor(() => expect(cards.openFor(headId)).toHaveLength(1));
    expect(nodeCards.pendingApprovals(nodeId)).toEqual([
      expect.objectContaining({ callId: "c1", tool: "write", taskId: card.id }),
    ]);

    expect(await nodeCards.decide({ nodeId, cardId: card.id, approve: true, grant: "15m" })).toBe(
      "answered",
    );

    expect(await first).toEqual({ approved: true });
    expect(await onHead).toEqual({ approved: true });
    expect(nodeCards.pendingApprovals(nodeId)).toEqual([]);
    expect(
      await nodeCards.decide({ nodeId, cardId: card.id, approve: true, grant: undefined }),
    ).toBe("not_waiting");
  });

  it("blocks without parking when the run stops while the call waits", async () => {
    const abort = new AbortController();
    const reply = nodeCards.approve(write("c1"), abort.signal);
    await openCard();
    abort.abort();
    expect(await reply).toEqual({ approved: false, blockReason: ABORTED_TEXT });
    expect(park).not.toHaveBeenCalled();
  });

  it("resumes a parked dialog with a prompt when no host waits on it", async () => {
    const reply = nodeCards.dialog(
      { sessionKey: nodeId, dialogId: "d1", kind: "confirm", title: "Deploy?", message: "now" },
      never(),
    );
    const card = await openCard();
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(await reply).toEqual({ answer: null });

    await answer(card.id, { kind: "confirm", value: true });
    expect(outbox().map((row) => row.request_id)).toEqual([`card:${card.id}:resume`]);
  });

  it("frees a parked child's wave slot and takes it back on the answer", async () => {
    const tree = sqliteTreeStore({ store, rows, now: () => 1 });
    const treeId = headId;
    const titles = Array.from({ length: WAVE_CAP }, (_, index) => `Sib ${index}`);
    const siblings = rows.addNodes(
      rows.node(nodeId)?.treeId ?? 0,
      titles.map((title) => ({ parentId: headId, role: "feature_build", title, cwd: "/repo" })),
    );
    const put = (id: string, order: number, state: "started" | "waiting") =>
      tree.transact((tx) =>
        tx.put(PiChildDocs, childKey(treeId, id), {
          parentId: headId,
          title: id,
          brief: "b",
          dependsOn: [],
          state,
          order,
        }),
      );
    await put(nodeId, 0, "started");
    // Five more started fill the wave; the last sibling waits for a slot.
    for (const [index, sibling] of siblings.entries()) {
      await put(sibling.id, index + 1, index < WAVE_CAP - 1 ? "started" : "waiting");
    }
    const stateOf = (id: string) =>
      tree.transact(async (tx) => (await tx.read(PiChildDocs, childKey(treeId, id)))?.state);
    const last = siblings.at(-1)?.id ?? "";

    const reply = nodeCards.approve(write("c1"), never());
    const card = await openCard();
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    await reply;
    expect(await stateOf(nodeId)).toBe("parked");
    expect(await stateOf(last)).toBe("started");

    await answer(card.id, { kind: "approval", approve: true });
    expect(await stateOf(nodeId)).toBe("started");
  });

  it("names a call's target for the card", () => {
    expect(callDetail({ command: "rm -rf build" })).toBe("rm -rf build");
    expect(callDetail({ path: "/a/b" })).toBe("/a/b");
    expect(callDetail({ url: "x" })).toBe('{"url":"x"}');
  });
});
