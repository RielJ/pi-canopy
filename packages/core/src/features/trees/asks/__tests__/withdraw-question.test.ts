/** A node takes back its own question, and is told of open ones when the user types instead. */
import type { JsonObject } from "@pi-canopy/shared/json";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { RequestIdSchema } from "@/features/harness/port/ids";
import { createReadModel } from "../../read-model/read-model";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";

const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };
const choice = (question: string) => ({
  question,
  header: "Pick",
  options: [
    { label: "A", description: "" },
    { label: "B", description: "" },
  ],
});

let fx: NodeFixture;
let calls = 0;
beforeEach(async () => {
  fx = await createNodeFixture();
  calls = 0;
});
afterEach(() => fx.close());

const call = (threadId: string, name: string, input: JsonObject) =>
  callTool(fx, { threadId, name, input, callId: `c${(calls += 1)}` });
const withdraw = (askId: string, threadId = fx.headId) =>
  call(threadId, "withdraw_question", { askId });
const ask = (threadId: string, to: string) =>
  call(threadId, "ask", { to, kind: "code", question: "Which port?\nIt matters." });
const eventually = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 5000 });
const status = async (threadId = fx.headId) =>
  (await createReadModel({ ...fx, waits: fx.nodes.waits }).header(threadId))?.status;
const refusal = (text: string) => ({ kind: "error", text: expect.stringContaining(text) });

function askId(threadId = fx.headId): string {
  const [card] = fx.nodes.waits.cardsOf(threadId);
  if (card?.kind !== "ask") throw new Error("no open ask");
  return card.askId;
}
const cardIds = () =>
  fx.nodes.waits.cardsOf(fx.headId).flatMap((card) => (card.kind === "prompt" ? [card.id] : []));

/** A child of the head whose first turn is held. */
async function startChild(title: string): Promise<string> {
  fx.fake.script([HELD]);
  await call(fx.headId, "propose_children", {
    children: [{ title, brief: `Do ${title}.`, mode: "build", independent: true }],
  });
  const id = fx.records
    .listThreads({ treeId: fx.headId, archived: true })
    .find((thread) => thread.title === title)?.id;
  if (id === undefined) throw new Error(`no node ${title}`);
  await eventually(() => expect(messagesTo(fx, id)).toHaveLength(1));
  return id;
}

/** The user types a message to the head; what the node got. */
async function type(text: string): Promise<string> {
  const sent = await fx.nodes.outbox.between(fx.headId, () =>
    fx.nodes.outbox.deliver(fx.headId, {
      requestId: RequestIdSchema.parse(`user:${text}`),
      parts: [{ type: "text", markdown: text }],
      whenBusy: "steer",
    }),
  );
  expect(sent).toMatchObject({ ok: true });
  return messagesTo(fx, fx.headId).at(-1) ?? "";
}

describe("withdraw_question", () => {
  it("returns a node with an open child from needs_you to idle", async () => {
    await startChild("a");
    const asked = await ask(fx.headId, "you");
    expect(asked).toMatchObject({ kind: "ok", text: expect.stringContaining(askId()) });
    expect(await status()).toEqual({ kind: "needs_you", cause: "ask_user" });

    expect(await withdraw(askId())).toMatchObject({ kind: "ok" });
    expect(fx.nodes.waits.cardsOf(fx.headId)).toEqual([]);
    expect(await status()).toMatchObject({ kind: "idle" });
  });

  it("drops the message to a node that did not get the question yet", async () => {
    const a = await startChild("a");
    const b = await startChild("b");
    await ask(a, "b");
    const id = askId(a);
    await fx.nodes.outbox.flush(fx.headId);
    expect(fx.nodes.outbox.isPending(b)).toBe(true);

    expect(await withdraw(id, a)).toMatchObject({ kind: "ok" });
    expect(fx.nodes.outbox.isPending(b)).toBe(false);
    expect(fx.nodes.waits.isParked(a)).toBe(false);
    expect(await call(b, "reply", { askId: id, answer: "x" })).toMatchObject(refusal("withdrawn"));
  });

  it("refuses an unknown id, another node's question, and one that is not open", async () => {
    const a = await startChild("a");
    expect(await withdraw("ask-none")).toMatchObject(refusal("No question has the id"));

    await ask(a, "you");
    const fromA = askId(a);
    expect(await withdraw(fromA)).toMatchObject(refusal("Another node asked"));
    fx.nodes.asks.answerAsUser({ askId: fromA, answer: "8080", from: a });
    expect(await withdraw(fromA, a)).toMatchObject(refusal("already answered"));

    await ask(fx.headId, "you");
    const own = askId();
    await withdraw(own);
    expect(await withdraw(own)).toMatchObject(refusal("already withdrawn"));
  });

  it("takes back an ask_user question", async () => {
    const asked = await call(fx.headId, "ask_user", { question: "Which name?" });
    const [id = ""] = cardIds();
    expect(asked).toMatchObject({ kind: "ok", text: expect.stringContaining(id) });
    expect(await withdraw(id)).toMatchObject({ kind: "ok" });
    expect(await status()).not.toMatchObject({ kind: "needs_you" });
  });

  it("refuses a card that only the user settles", async () => {
    await fx.close();
    fx = await createNodeFixture(undefined, { headMode: "discuss" });
    await call(fx.headId, "propose_build", { recommend: "own_worktree", reason: "Sync code." });
    const [card] = fx.nodes.waits.cardsOf(fx.headId);
    if (card?.kind !== "build") throw new Error("no build card");
    expect(await withdraw(card.id)).toMatchObject(refusal("Only the user"));
    expect(fx.nodes.waits.isParked(fx.headId)).toBe(true);
  });

  it("sends the answers of a call once its last open question is withdrawn", async () => {
    await call(fx.headId, "ask_user", { questions: [choice("One?"), choice("Two?")] });
    const [one = "", two = ""] = cardIds();
    await fx.nodes.answers.answer({ cardId: two, answer: { kind: "select", choices: ["B"] } });
    expect(messagesTo(fx, fx.headId)).toEqual([]);
    await withdraw(one);
    await eventually(() =>
      expect(messagesTo(fx, fx.headId).at(-1)).toContain(
        "**One?**\n(You withdrew this question.)\n\n**Two?**\nB",
      ),
    );
  });
});

describe("a message the user types", () => {
  it("names the questions open to the user, and leaves them open", async () => {
    await call(fx.headId, "ask_user", { question: "Which name?" });
    await ask(fx.headId, "you");
    const ids = fx.nodes.waits.questionsToUser(fx.headId).map(({ id }) => id);
    expect(ids).toHaveLength(2);

    const got = await type("Take 8080.");
    expect(got).toMatch(/^\[canopy\] The user typed[\s\S]*\n\nTake 8080\.$/);
    for (const id of ids) expect(got).toContain(id);
    expect(got).toContain("Which port?");
    expect(got).not.toContain("It matters.");
    expect(fx.nodes.waits.questionsToUser(fx.headId)).toHaveLength(2);
  });

  it("gets no note without such a question, or before a slash command", async () => {
    expect(await type("Hello.")).toBe("Hello.");
    await ask(fx.headId, "you");
    await type("/name x");
    expect(messagesTo(fx, fx.headId).join()).not.toContain("[canopy]");
    await withdraw(askId());
    expect(await type("Go on.")).toBe("Go on.");
  });
});
