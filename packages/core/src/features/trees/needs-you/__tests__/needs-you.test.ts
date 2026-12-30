/** The Needs-you view over a tree of nodes on the fake harness. */
import type { JsonObject } from "@pi-canopy/shared/json";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { createReadModel } from "../../read-model/read-model";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";

const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };
const APPROVAL: ScriptedTurn = {
  steps: [
    { kind: "requireApproval" },
    { kind: "toolCall", name: "bash", toolKind: "shell", paths: [], args: {}, output: "" },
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

function idOf(title: string): string {
  const found = fx.records.listThreads({ treeId: fx.headId }).find((each) => each.title === title);
  if (found === undefined) throw new Error(`no node ${title}`);
  return found.id;
}

/** Adds a child whose first turn is `turn`, and waits until that turn runs. */
async function add(parentId: string, title: string, turn = HELD, more: JsonObject = {}) {
  fx.fake.script([turn]);
  const children = [{ title, brief: `Do ${title}.`, mode: "discuss", independent: true, ...more }];
  await call(parentId, "propose_children", { children });
  await vi.waitFor(() => expect(messagesTo(fx, idOf(title))).toHaveLength(1), { timeout: 5000 });
  return idOf(title);
}

function view(id: string) {
  const found = fx.nodes.needsYou.view(id);
  if (found === undefined) throw new Error(`no view of ${id}`);
  return found;
}

async function graphNode(id: string) {
  const { waits, needsYou } = fx.nodes;
  const nodes = await createReadModel({ ...fx, waits, needsYou }).treeNodes(fx.headId);
  return nodes?.find((node) => node.id === id);
}

describe("needs you", () => {
  it("shows a grandchild's card to every node above it, open and then answered", async () => {
    const lead = await add(fx.headId, "lead", HELD, { lead: true });
    const below = await add(lead, "below");
    const other = await add(fx.headId, "other");
    await call(below, "ask_user", { question: "What name?" });

    const [item, second] = view(fx.headId).open;
    expect(second).toBeUndefined();
    expect(item).toMatchObject({
      node: { threadId: below, title: "below", viaTitles: ["lead"] },
      card: { kind: "prompt", prompt: { title: "What name?" } },
    });
    expect(view(lead).open[0]?.node.viaTitles).toEqual([]);
    expect(view(below).open[0]?.node.viaTitles).toEqual([]);
    expect(view(other)).toEqual({ open: [], answered: [] });
    expect(fx.nodes.needsYou.view("none")).toBeUndefined();
    expect((await graphNode(fx.headId))?.needsYou).toBe(1);
    expect((await graphNode(lead))?.needsYou).toBe(1);
    expect(await graphNode(below)).not.toHaveProperty("needsYou");

    if (item?.card.kind !== "prompt") throw new Error("expected a prompt");
    await fx.nodes.answers.answer({ cardId: item.card.id, answer: { kind: "text", text: "Ann" } });
    expect(view(fx.headId)).toMatchObject({
      open: [],
      answered: [
        {
          node: { threadId: below },
          card: { id: item.card.id },
          answer: { text: "Ann", answeredFrom: below },
        },
      ],
    });
    expect(await graphNode(fx.headId)).not.toHaveProperty("needsYou");
    // The answer reaches the node that asked, never the head (NY-3).
    expect(messagesTo(fx, fx.headId)).toEqual([]);
  });

  it("holds an ask between nodes only when the user answers it", async () => {
    const a = await add(fx.headId, "a");
    const b = await add(fx.headId, "b");
    await call(a, "ask", { to: "b", kind: "code", question: "Which port?" });
    expect(view(fx.headId).open).toEqual([]);
    const ask = (await graphNode(a))?.ask;
    if (ask === undefined) throw new Error("expected the ask on the graph node");
    expect(ask).toMatchObject({ question: "Which port?", toTitle: "b" });
    fx.nodes.asks.answerAsUser({ askId: ask.askId, answer: "8080", from: fx.headId });
    expect(view(fx.headId).answered).toMatchObject([
      { node: { threadId: a }, answer: { text: "8080", answeredFrom: fx.headId } },
    ]);
    expect(await graphNode(a)).not.toHaveProperty("ask");

    await call(b, "ask", { to: "you", kind: "product", question: "Which plan?" });
    expect(view(fx.headId).open).toMatchObject([
      { node: { threadId: b }, card: { kind: "ask", toTitle: "you" } },
    ]);
    expect(await graphNode(b)).not.toHaveProperty("ask");
  });

  it("shows an approval on the graph node, and the decision in words", async () => {
    const a = await add(fx.headId, "a", APPROVAL);
    const approval = await vi.waitFor(async () => {
      const [first] = (await graphNode(a))?.approvals ?? [];
      if (first === undefined) throw new Error("no approval yet");
      return first;
    });
    expect(approval.tool).toBe("bash");
    await fx.nodes.answers.answer({
      cardId: approval.id,
      answer: { kind: "approval", approve: false, note: "Use the build script." },
      from: fx.headId,
    });
    expect(view(fx.headId).answered).toMatchObject([
      { answer: { text: "Denied", note: "Use the build script.", answeredFrom: fx.headId } },
    ]);
    expect(await graphNode(a)).not.toHaveProperty("approvals");
  });
});
