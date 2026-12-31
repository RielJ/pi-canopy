/** `ask` and `reply` between nodes, and how an unanswered ask reaches the user, on the fake. */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject } from "@pi-canopy/shared/json";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { createReadModel } from "../../read-model/read-model";
import type { ThreadRecord } from "../../records/thread-records";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";

const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };
/** A turn that stops at a tool call until the user approves it. */
const APPROVAL: ScriptedTurn = {
  steps: [
    { kind: "requireApproval" },
    { kind: "toolCall", name: "bash", toolKind: "shell", paths: ["x"], args: {}, output: "ok" },
  ],
  usage: null,
};

let fx: NodeFixture;
let calls = 0;
beforeEach(async () => {
  fx = await createNodeFixture();
  calls = 0;
});
afterEach(() => fx.close());

const call = (threadId: string, name: string, input: JsonObject) =>
  callTool(fx, { threadId, name, input, callId: `c${(calls += 1)}` });

function node(title: string): ThreadRecord {
  const found = fx.records
    .listThreads({ treeId: fx.headId, archived: true })
    .find((thread) => thread.title === title);
  if (found === undefined) throw new Error(`no node ${title}`);
  return found;
}

const eventually = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 5000 });
const last = (threadId: string) => messagesTo(fx, threadId).at(-1) ?? "";
const status = async (threadId: string) =>
  (await createReadModel({ ...fx, waits: fx.nodes.waits }).header(threadId))?.status;

/** Children of the head whose first turn is held, so they stay busy until {@link release}. */
const start = (...titles: string[]) =>
  startWith(
    titles.map(() => HELD),
    ...titles,
  );

/** Children of the head, each with its own first turn. */
async function startWith(turns: ScriptedTurn[], ...titles: string[]): Promise<ThreadRecord[]> {
  fx.fake.script(turns);
  await call(fx.headId, "propose_children", {
    children: titles.map((title) => ({ title, brief: `Do ${title}.`, mode: "build" })),
  });
  await eventually(() => {
    for (const title of titles) expect(messagesTo(fx, node(title).id)).toHaveLength(1);
  });
  return titles.map(node);
}

function release(title: string): void {
  const { sessionId } = node(title);
  if (sessionId === null) throw new Error("expected a session");
  fx.fake.release({ sessionId });
}

const ask = (threadId: string, to: string, more: JsonObject = {}) =>
  call(threadId, "ask", { to, kind: "code", question: "Which port?\nIt matters.", ...more });

/** The id of the approval that holds the node's turn. */
const approvalOf = (threadId: string): Promise<string> =>
  vi.waitFor(() => {
    const card = fx.nodes.waits.cardsOf(threadId).find(({ kind }) => kind === "approval");
    if (card?.kind !== "approval") throw new Error("no approval yet");
    return card.id;
  });

function askCard(threadId: string) {
  const [card] = fx.nodes.waits.cardsOf(threadId);
  if (card?.kind !== "ask") throw new Error("no open ask");
  return card;
}

describe("ask", () => {
  it("parks the node until its parent replies, and passes the reply on", async () => {
    await start("a");
    const { id } = node("a");
    const result = await ask(id, "parent");
    expect(result).toMatchObject({ kind: "ok", text: expect.stringContaining("End your turn") });
    expect(await status(id)).toEqual({ kind: "waiting_on_parent" });
    release("a");
    const { askId } = askCard(id);
    await eventually(() => expect(messagesTo(fx, fx.headId).join()).toContain(askId));

    expect(await call(fx.headId, "reply", { askId, answer: "8080" })).toMatchObject({ kind: "ok" });
    await eventually(() =>
      expect(messagesTo(fx, id)).toContainEqual(
        expect.stringMatching(/answered your question "Which port\?":\n\n8080$/),
      ),
    );
    expect(fx.nodes.waits.isParked(id)).toBe(false);
    expect(await call(fx.headId, "reply", { askId, answer: "9090" })).toMatchObject({
      kind: "error",
      text: expect.stringContaining("already answered"),
    });
  });

  it("finds a node by title or id, and refuses an unknown one, itself, and a foreign reply", async () => {
    const [a, b] = await start("a", "b");
    if (a === undefined || b === undefined) throw new Error("no children");
    for (const wrong of ["nobody", "a", a.id]) {
      expect(await ask(a.id, wrong)).toMatchObject({ kind: "error" });
    }
    await ask(a.id, "b");
    expect(await status(a.id)).toEqual({ kind: "waiting_on_node", nodeId: b.id, title: "b" });
    const tree = fx.records.getTree(b.treeId);
    if (tree === undefined) throw new Error("no tree");
    await writeFile(join(fx.nodes.folders.recordedFolderOf(b, tree.repo), "log.txt"), "x\n");
    const reply = { askId: askCard(a.id).askId, answer: "x", files: ["log.txt"] };
    expect(await call(fx.headId, "reply", reply)).toMatchObject({ kind: "error" });
    expect(await call(b.id, "reply", reply)).toMatchObject({ kind: "ok" });
    release("a");
    await eventually(() =>
      expect(messagesTo(fx, a.id).join()).toMatch(/shared\/\w+\/handed-over-\w+\/log\.txt/),
    );
  });

  it.each([
    ["to you", "you", {}],
    ["from the head to its parent", "parent", {}],
    ["about a product decision", "parent", { kind: "product" }],
  ])("goes to the user when it is %s", async (_name, to, more) => {
    await ask(fx.headId, to, more);
    expect(askCard(fx.headId).toTitle).toBe("you");
    await eventually(async () =>
      expect(await status(fx.headId)).toEqual({ kind: "needs_you", cause: "ask_user" }),
    );
  });

  it("reaches a node that waits on another node, which stays parked after its reply", async () => {
    const [a, b] = await start("a", "b");
    if (a === undefined || b === undefined) throw new Error("no children");
    // The head and b hold the turn of the question they get.
    fx.fake.script([HELD, HELD]);
    await call(b.id, "report", { result: "done", text: "Done." });
    await eventually(() => expect(messagesTo(fx, fx.headId).join()).toContain("Done."));
    await ask(b.id, "parent");
    release("b");
    await ask(a.id, "b");
    expect(askCard(a.id).toTitle).toBe("b");
    await eventually(() => expect(last(b.id)).toContain(askCard(a.id).askId));
    const reply = { askId: askCard(a.id).askId, answer: "8080" };
    expect(await call(b.id, "reply", reply)).toMatchObject({ kind: "ok" });
    release("b");
    await eventually(() => expect(node("b").lastTurn?.state.kind).toBe("completed"));
    await fx.nodes.scheduler.stop();
    expect(node("b").lifecycle).toBe("active");
    expect(fx.nodes.waits.isParked(b.id)).toBe(true);
    expect(messagesTo(fx, b.id)).toHaveLength(2);
  });

  it("lets two nodes that ask each other both answer, without the user", async () => {
    const [a, b] = await start("a", "b");
    if (a === undefined || b === undefined) throw new Error("no children");
    await ask(a.id, "b");
    await ask(b.id, "a");
    const [fromA, fromB] = [askCard(a.id), askCard(b.id)];
    expect([fromA.toTitle, fromB.toTitle]).toEqual(["b", "a"]);
    await call(b.id, "reply", { askId: fromA.askId, answer: "for a" });
    expect(fx.nodes.waits.isParked(b.id)).toBe(true);
    await call(a.id, "reply", { askId: fromB.askId, answer: "for b" });
    release("a");
    release("b");
    await eventually(() => expect(messagesTo(fx, a.id).join()).toContain("for a"));
    await eventually(() => expect(messagesTo(fx, b.id).join()).toContain("for b"));
    expect(fx.nodes.waits.cardsOf(a.id)).toEqual([]);
    expect(fx.nodes.waits.cardsOf(b.id)).toEqual([]);
  });

  it("reaches a node whose own card waits for the user, which stays open", async () => {
    const [a] = await start("a");
    if (a === undefined) throw new Error("no child");
    await call(fx.headId, "ask_user", { question: "Which name?" });
    fx.fake.script([HELD]);
    await ask(a.id, "parent");
    const { askId, toTitle } = askCard(a.id);
    expect(toTitle).toBe(fx.records.getThread(fx.headId)?.title);
    expect(await status(a.id)).toEqual({ kind: "waiting_on_parent" });
    await eventually(() => expect(last(fx.headId)).toContain(askId));
    expect(await call(fx.headId, "reply", { askId, answer: "8080" })).toMatchObject({ kind: "ok" });
    release("a");
    await eventually(() => expect(messagesTo(fx, a.id).join()).toContain("8080"));
    expect(fx.nodes.waits.cardsOf(fx.headId)).toMatchObject([{ kind: "prompt" }]);
  });

  it("skips a node whose turn is held for the user's approval", async () => {
    const [a, b] = await startWith([APPROVAL, HELD], "a", "b");
    if (a === undefined || b === undefined) throw new Error("no children");
    await approvalOf(a.id);
    await ask(b.id, "a");
    expect(askCard(b.id).toTitle).toBe(fx.records.getThread(fx.headId)?.title);
    expect(await status(b.id)).toEqual({ kind: "waiting_on_parent", handedOverFrom: "a" });
    await eventually(() =>
      expect(messagesTo(fx, fx.headId).join()).toContain("which cannot answer now"),
    );
  });

  it("waits for the head when its turn is held, instead of going to the user", async () => {
    const [a] = await start("a");
    if (a === undefined) throw new Error("no child");
    fx.fake.script([APPROVAL, HELD]);
    fx.records.batch(() => fx.nodes.outbox.post({ key: "go", threadId: fx.headId, text: "Go." }));
    await fx.nodes.outbox.flush(fx.headId);
    const cardId = await approvalOf(fx.headId);
    await ask(a.id, "parent");
    const { askId, toTitle } = askCard(a.id);
    expect(toTitle).toBe(fx.records.getThread(fx.headId)?.title);
    expect(messagesTo(fx, fx.headId).join()).not.toContain(askId);
    await fx.nodes.answers.answer({ cardId, answer: { kind: "approval", approve: true } });
    await eventually(() => expect(last(fx.headId)).toContain(askId));
  });
});

describe("an unanswered ask", () => {
  it("is reminded once, then goes to the user, whose answer reaches the node", async () => {
    await start("a");
    const { id } = node("a");
    // The head ends the turn of the question, and the one of the reminder, without a reply.
    await ask(id, "parent");
    release("a");
    const { askId } = askCard(id);
    await eventually(() => expect(askCard(id).toTitle).toBe("you"));
    const reminders = messagesTo(fx, fx.headId).filter((text) =>
      text.includes("still wait for your answer"),
    );
    expect(reminders).toEqual([expect.stringContaining(askId)]);

    const { asks } = fx.nodes;
    expect(() => asks.answerAsUser({ askId, answer: "1", from: "elsewhere" })).toThrow("No ask");
    asks.answerAsUser({ askId, answer: "8080", from: fx.headId });
    asks.answerAsUser({ askId, answer: "9090", from: fx.headId });
    await eventually(() =>
      expect(messagesTo(fx, id).join()).toContain("The user answered your question"),
    );
    expect(messagesTo(fx, id).join()).not.toContain("9090");
  });

  it("goes to the user after a reminder also when the node that owes it waits for the user", async () => {
    const [a] = await start("a");
    if (a === undefined) throw new Error("no child");
    await call(fx.headId, "ask_user", { question: "Which name?" });
    await ask(a.id, "parent");
    await eventually(() => expect(askCard(a.id).toTitle).toBe("you"));
    const reminders = messagesTo(fx, fx.headId).filter((text) => text.includes("still wait for"));
    expect(reminders).toHaveLength(1);
  });

  it("goes to the user after a reminder also when the node that owes it waits on a node", async () => {
    const [a, b] = await start("a", "b");
    if (a === undefined || b === undefined) throw new Error("no children");
    // The head holds b's question, so b waits on a node all along.
    fx.fake.script([HELD]);
    await ask(b.id, "parent");
    await eventually(() => expect(messagesTo(fx, fx.headId).join()).toContain(askCard(b.id).askId));
    await ask(a.id, "b");
    release("b");
    await eventually(() => expect(askCard(a.id).toTitle).toBe("you"));
    expect(askCard(a.id).meantFor).toBe("b");
    expect(messagesTo(fx, b.id).filter((text) => text.includes("still wait for"))).toHaveLength(1);
    expect(askCard(b.id).toTitle).toBe(fx.records.getThread(fx.headId)?.title);
  });

  it("survives a restart: the head is still reminded, and its reply arrives", async () => {
    await start("a");
    const { id } = node("a");
    // The restart cuts off the head's turn of the question, so no turn end is ever heard.
    fx.fake.script([HELD]);
    await ask(id, "parent");
    const { askId } = askCard(id);
    await eventually(() => expect(last(fx.headId)).toContain(askId));
    await fx.nodes.stop();
    const after = { ...fx, ...(await fx.restart()) };
    after.fake.script([HELD, HELD]);
    after.nodes.start();
    // The cut turn goes on first; the reminder comes when it ends without the answer.
    await eventually(() => expect(last(fx.headId)).toContain("Go on where you were"));
    await eventually(() =>
      expect(fx.records.getThread(fx.headId)?.lastTurn?.state.kind).toBe("running"),
    );
    const headSession = fx.records.getThread(fx.headId)?.sessionId;
    if (headSession === null || headSession === undefined) throw new Error("no head session");
    after.fake.release({ sessionId: headSession });
    await eventually(() =>
      expect(messagesTo(after, fx.headId).at(-1)).toContain("still wait for your answer"),
    );
    const reply = { threadId: fx.headId, name: "reply", callId: "r1" };
    expect(await callTool(after, { ...reply, input: { askId, answer: "8080" } })).toMatchObject({
      kind: "ok",
    });
    await eventually(() => expect(messagesTo(after, id).join()).toContain("8080"));
  });

  it("keeps the node that owes the answer from being done", async () => {
    const [a, b] = await start("a", "b");
    if (a === undefined || b === undefined) throw new Error("no children");
    await call(b.id, "report", { result: "done", text: "Done." });
    // The script is one queue for all sessions: the head's turn must start before b's is added.
    await eventually(() => expect(messagesTo(fx, fx.headId).join()).toContain("Done."));
    await ask(a.id, "b");
    // b's next turn, after the question, is held too.
    fx.fake.script([HELD]);
    release("b");
    await eventually(() => expect(messagesTo(fx, b.id)).toHaveLength(2));
    expect(node("b").lifecycle).toBe("active");
    await call(b.id, "reply", { askId: askCard(a.id).askId, answer: "x" });
    release("b");
    await eventually(() => expect(node("b").lifecycle).toBe("completed"));
  });

  it("moves up when the node it was sent to is removed", async () => {
    const [a, b] = await start("a", "b");
    if (a === undefined || b === undefined) throw new Error("no children");
    await ask(a.id, "b");
    const { askId } = askCard(a.id);
    await call(fx.headId, "remove_node", { threadId: b.id, reason: "Not needed." });
    const [question] = fx.nodes.waits.cardsOf(fx.headId);
    if (question?.kind !== "prompt") throw new Error("expected the remove question");
    await fx.nodes.answers.answer({
      cardId: question.id,
      answer: { kind: "confirm", value: true },
    });
    expect(node("b").lifecycle).toBe("dropped");
    expect(askCard(a.id).toTitle).toBe(fx.records.getThread(fx.headId)?.title);
    await eventually(() => expect(messagesTo(fx, fx.headId).join()).toContain(askId));
  });

  it.each([
    [
      "moved to the user",
      async (_asker: string, busy: string) => {
        await fx.nodes.sessions.stopRun(busy);
        await eventually(() => expect(askCard(node("a").id).toTitle).toBe("you"));
      },
    ],
    [
      "was answered",
      async (asker: string) => {
        const { askId } = askCard(asker);
        fx.nodes.asks.answerAsUser({ askId, answer: "8080", from: asker });
      },
    ],
    [
      "ended with the node that asked",
      async (asker: string) => {
        fx.records.batch(() => fx.nodes.endWaits([asker]));
      },
    ],
  ])("does not reach a busy node after it %s", async (_name, end) => {
    const [a, b] = await start("a", "b");
    if (a === undefined || b === undefined) throw new Error("no children");
    await ask(a.id, "b");
    const { askId } = askCard(a.id);
    await fx.nodes.outbox.flush(fx.headId);
    expect(fx.nodes.outbox.isPending(b.id)).toBe(true);
    await end(a.id, b.id);
    expect(fx.nodes.outbox.isPending(b.id)).toBe(false);
    // Before the turn ends, or b is reminded to report first.
    fx.nodes.outbox.post({ key: "next", threadId: b.id, text: "Next." });
    await fx.nodes.outbox.flush(fx.headId);
    release("b");
    await eventually(() => expect(messagesTo(fx, b.id).join()).toContain("Next."));
    expect(messagesTo(fx, b.id).join()).not.toContain(askId);
  });

  it("goes straight to the user when the user stopped the node that owes it", async () => {
    const [a, b] = await start("a", "b");
    if (a === undefined || b === undefined || b.sessionId === null) throw new Error("no children");
    await ask(a.id, "b");
    fx.fake.script([HELD]);
    release("b");
    await eventually(() => expect(messagesTo(fx, b.id)).toHaveLength(2));
    await fx.fake.abort({ sessionId: b.sessionId });
    await eventually(() => expect(askCard(a.id).toTitle).toBe("you"));
    expect(last(b.id)).not.toContain("still wait");
  });
});
