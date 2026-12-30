/** Any node can read what the nodes of its tree asked, also what went to the user. */
import type { JsonObject } from "@pi-canopy/shared/json";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import { MAX_QUESTIONS } from "../list-questions";

let fx: NodeFixture;
let calls = 0;
beforeEach(async () => {
  fx = await createNodeFixture();
  calls = 0;
});
afterEach(() => fx.close());

const call = (threadId: string, name: string, input: JsonObject) =>
  callTool(fx, { threadId, name, input, callId: `c${(calls += 1)}` });
const list = async (threadId = fx.headId, input: JsonObject = {}) =>
  (await call(threadId, "list_questions", input)).text;
const ask = (threadId: string, to: string, kind: string, question: string) =>
  call(threadId, "ask", { to, kind, question });

/** Two children of the head, side by side, each held in its first turn. */
async function siblings(): Promise<[string, string]> {
  fx.fake.script([
    { steps: [{ kind: "hold" }], usage: null },
    { steps: [{ kind: "hold" }], usage: null },
  ]);
  await call(fx.headId, "propose_children", {
    children: ["One", "Two"].map((title) => ({
      title,
      brief: `Do ${title}.`,
      mode: "build",
      independent: true,
    })),
  });
  const [one, two] = ["One", "Two"].map(
    (title) =>
      fx.records.listThreads({ treeId: fx.headId }).find((each) => each.title === title)?.id,
  );
  if (one === undefined || two === undefined) throw new Error("no children");
  await vi.waitFor(() => {
    expect(messagesTo(fx, one)).toHaveLength(1);
    expect(messagesTo(fx, two)).toHaveLength(1);
  });
  return [one, two];
}
const numberOf = (id: string) => `#${fx.records.getThread(id)?.number}`;

it("shows the head and a sibling a question that went to the user", async () => {
  const [one, two] = await siblings();
  expect(await list()).toBe("No open questions.");
  await ask(one, "parent", "permission", "May I change place.ts?\n\n- It is outside my list.");
  const shown =
    `## ${numberOf(one)} "One" asks the user (permission), open\n\n` +
    "May I change place.ts?\n\n- It is outside my list.";
  expect(await list()).toBe(shown);
  expect(await list(two)).toBe(shown);
  expect(await list(fx.headId, { node: numberOf(two) })).toBe("No open questions.");
  expect(await call(fx.headId, "list_questions", { node: "#99" })).toMatchObject({ kind: "error" });
});

it("shows the choices of ask_user, and who a question to a node went to", async () => {
  const [one, two] = await siblings();
  await call(one, "ask_user", {
    questions: [
      {
        question: "Which name?",
        header: "Name",
        options: [
          { label: "A", description: "Short." },
          { label: "B", description: "" },
        ],
      },
    ],
  });
  await ask(two, numberOf(one), "code", "Which port?");
  const listed = await list();
  expect(listed).toContain("Which name?\n\nOptions:\n- A: Short.\n- B");
  expect(listed).toContain(`${numberOf(two)} "Two" asks ${numberOf(one)} "One" (code), open`);
});

it("shows answers only when asked to, and never the answer to a secret", async () => {
  const [one] = await siblings();
  await ask(one, "you", "product", "Which colour?");
  await ask(one, "you", "secret", "Which API key?");
  for (const card of fx.nodes.waits.cardsOf(one)) {
    if (card.kind !== "ask") throw new Error("no ask");
    const answer = card.askKind === "secret" ? "sk-123" : "Blue";
    fx.nodes.asks.answerAsUser({ askId: card.askId, answer, from: one });
  }
  expect(await list()).toBe("No open questions.");
  const listed = await list(fx.headId, { answered: true });
  expect(listed).toContain("Which colour?\n\nAnswer: Blue");
  expect(listed).toContain("Which API key?\n\nAnswer: (Answered.");
  expect(listed).not.toContain("sk-123");
});

it("leaves out withdrawn questions and other trees", async () => {
  const [one] = await siblings();
  await ask(one, "you", "product", "Which colour?");
  const repo = fx.records.getTree(fx.headId)?.repo;
  if (repo === undefined) throw new Error("no tree");
  fx.records.createTree({
    tree: { harness: "pi", projectId: null, repo, title: "Other" },
    head: { id: "t-other", title: "Other", mode: "discuss" },
  });
  expect(await list("t-other")).toBe("No open questions.");
  const [card] = fx.nodes.waits.cardsOf(one);
  if (card?.kind !== "ask") throw new Error("no ask");
  await call(one, "withdraw_question", { askId: card.askId });
  expect(await list(fx.headId, { answered: true })).toBe("No questions.");
});

it("shows the newest questions and says how many it left out", async () => {
  const [one] = await siblings();
  for (let at = 1; at <= MAX_QUESTIONS + 2; at += 1)
    await ask(one, "you", "product", `Number ${at}?`);
  const listed = await list();
  expect(listed.split("\n")[0]).toBe("2 older ones are not shown: use `node`.");
  expect(listed.match(/^## /gm)).toHaveLength(MAX_QUESTIONS);
  expect(listed).toContain(`Number ${MAX_QUESTIONS + 2}?`);
  expect(listed).not.toContain("Number 2?");
});
