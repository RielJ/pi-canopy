/** `ask_user` parks a node on its cards, and the user's answers wake it, on the fake harness. */
import { ASK_USER_TOOL_NAMES } from "@pi-canopy/shared/canopy-tools/ask-user";
import type { CardAnswer } from "@pi-canopy/shared/cards/cards";
import type { JsonObject } from "@pi-canopy/shared/json";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { DEFAULT_BUILD_CAP } from "@pi-canopy/shared/settings/project-settings";
import { createReadModel } from "../../read-model/read-model";
import type { ThreadRecord } from "../../records/thread-records";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";

const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };
const COLOUR = {
  question: "Which colour?",
  header: "Colour",
  options: [
    { label: "Red", description: "Loud." },
    { label: "Blue", description: "Calm." },
  ],
};
const SIZE = {
  ...COLOUR,
  question: "Which size?",
  options: [
    { label: "S", description: "" },
    { label: "L", description: "" },
  ],
};

let fx: NodeFixture;
let calls = 0;
beforeEach(async () => {
  fx = await createNodeFixture();
  calls = 0;
});
afterEach(() => fx.close());

const call = (name: string, input: JsonObject, threadId = fx.headId) =>
  callTool(fx, { threadId, name, input, callId: `c${(calls += 1)}` });
const propose = (count: number, mode = "build") =>
  call("propose_children", {
    children: Array.from({ length: count }, (_, index) => ({
      title: `n${index}`,
      brief: `Do n${index}.`,
      mode,
    })),
  });

function child(title: string): ThreadRecord {
  const found = fx.records
    .listThreads({ treeId: fx.headId, archived: true })
    .find((thread) => thread.title === title);
  if (found === undefined) throw new Error(`no child ${title}`);
  return found;
}

const cardsOf = (threadId: string, on: Pick<NodeFixture, "nodes"> = fx) =>
  on.nodes.waits.cardsOf(threadId).flatMap((card) => (card.kind === "prompt" ? [card] : []));
const cardId = (threadId: string, index = 0): string => {
  const card = cardsOf(threadId)[index];
  if (card === undefined) throw new Error("no such card");
  return card.id;
};
const answer = (id: string, value: CardAnswer) =>
  fx.nodes.answers.answer({ cardId: id, answer: value });
const text = (value: string): CardAnswer => ({ kind: "text", text: value });
const last = (threadId: string, on: Pick<NodeFixture, "fake" | "records"> = fx) =>
  messagesTo(on, threadId).at(-1) ?? "";
const eventually = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 5000 });
const pause = () => new Promise((resolve) => setTimeout(resolve, 100));

describe("ask_user", () => {
  it.each(ASK_USER_TOOL_NAMES)("sends every answer of a %s call in one message", async (name) => {
    const result = await call(name, { questions: [COLOUR, SIZE] });
    expect(result).toMatchObject({ kind: "ok", text: expect.stringContaining("End your turn") });
    expect(cardsOf(fx.headId).map(({ origin, prompt }) => ({ origin, prompt }))).toEqual([
      {
        origin: "canopy",
        prompt: {
          kind: "select",
          title: "Which colour?",
          options: COLOUR.options,
          multiSelect: false,
        },
      },
      {
        origin: "canopy",
        prompt: {
          kind: "select",
          title: "Which size?",
          options: [{ label: "S" }, { label: "L" }],
          multiSelect: false,
        },
      },
    ]);
    const [first, second] = [cardId(fx.headId, 0), cardId(fx.headId, 1)];
    expect(await answer(first, { kind: "select", choices: ["Red"] })).toEqual({
      answer: { kind: "select", choices: ["Red"] },
      delivery: "queued",
    });
    await pause();
    expect(messagesTo(fx, fx.headId)).toEqual([]);
    await answer(second, text("XXL"));
    await eventually(() =>
      expect(messagesTo(fx, fx.headId)).toEqual([
        "[canopy] The user answered:\n\n**Which colour?**\nRed\n\n**Which size?**\nXXL",
      ]),
    );
    expect(fx.nodes.waits.isParked(fx.headId)).toBe(false);
  });

  it("takes several choices where the question allows them", async () => {
    await call("ask_user", { questions: [{ ...COLOUR, multiSelect: true }] });
    const id = cardId(fx.headId);
    await expect(answer(id, { kind: "select", choices: ["Red", "Red"] })).rejects.toMatchObject({
      status: 400,
    });
    await answer(id, { kind: "select", choices: ["Red", "Blue"] });
    await eventually(() => expect(last(fx.headId)).toContain("**Which colour?**\nRed, Blue"));
  });

  it("asks a free-text question with an input card, and tells the node of a refusal", async () => {
    await call("ask_user", { question: "What name?" });
    expect(cardsOf(fx.headId)[0]?.prompt).toEqual({ kind: "input", title: "What name?" });
    await answer(cardId(fx.headId), { kind: "reject" });
    await eventually(() => expect(last(fx.headId)).toContain("declined to answer"));
  });

  it("refuses a call with neither shape and opens nothing", async () => {
    expect(await call("ask_user", {})).toMatchObject({ kind: "error" });
    expect(cardsOf(fx.headId)).toEqual([]);
  });

  it("returns the first answer again, also when two arrive together", async () => {
    await call("ask_user", { question: "What name?" });
    const id = cardId(fx.headId);
    const both = await Promise.all([answer(id, text("Ann")), answer(id, text("Bob"))]);
    expect(both.map((each) => each.answer)).toEqual([text("Ann"), text("Ann")]);
    await eventually(() => expect(messagesTo(fx, fx.headId)).toHaveLength(1));
  });

  it("refuses an answer that does not fit, and keeps the card open", async () => {
    await call("ask_user", { questions: [COLOUR] });
    const id = cardId(fx.headId);
    for (const wrong of [
      { kind: "select", choices: ["Green"] },
      { kind: "select", choices: ["Red", "Blue"] },
      { kind: "confirm", value: true },
      { kind: "approval", approve: true },
      text("  "),
    ] satisfies CardAnswer[]) {
      await expect(answer(id, wrong)).rejects.toMatchObject({ status: 400, code: "bad_request" });
    }
    expect(cardsOf(fx.headId)).toHaveLength(1);
  });

  it("keeps the card over a closed tree and a restart, and answers it after Reopen", async () => {
    await call("ask_user", { question: "What name?" });
    const id = cardId(fx.headId);
    const closed = { outcome: "abandoned", reason: null, at: 1 } as const;
    fx.records.updateTree({ id: fx.headId, patch: { closed } });
    await expect(answer(id, text("Ann"))).rejects.toMatchObject({ status: 409, code: "conflict" });
    fx.records.updateTree({ id: fx.headId, patch: { closed: null } });

    await fx.nodes.stop();
    const after = await fx.restart();
    after.nodes.start();
    expect(cardsOf(fx.headId, after)).toHaveLength(1);
    await after.nodes.answers.answer({ cardId: id, answer: text("Ann") });
    await eventually(() =>
      expect(last(fx.headId, { ...after, records: fx.records })).toContain("**What name?**\nAnn"),
    );
  });
});

describe("a parked child", () => {
  it("is not reminded, and is reminded once it runs again without a report", async () => {
    fx.fake.script([HELD]);
    await propose(1);
    const { id } = child("n0");
    await eventually(() => expect(messagesTo(fx, id)).toEqual(["Do n0."]));
    await call("ask_user", { question: "What name?" }, id);
    fx.fake.release({ sessionId: child("n0").sessionId ?? fail() });
    await pause();
    expect(messagesTo(fx, id)).toEqual(["Do n0."]);
    await answer(cardId(id), text("Ann"));
    await eventually(() => {
      const [, answered, reminder] = messagesTo(fx, id);
      expect(answered).toContain("Ann");
      expect(reminder).toContain("ended without a report");
    });
  });

  it("is not done although it reported", async () => {
    fx.fake.script([HELD]);
    await propose(1, "discuss");
    const { id } = child("n0");
    await eventually(() => expect(messagesTo(fx, id)).toEqual(["Do n0."]));
    await call("report", { result: "done", text: "Did it." }, id);
    await call("ask_user", { question: "What name?" }, id);
    fx.fake.release({ sessionId: child("n0").sessionId ?? fail() });
    await pause();
    expect(child("n0").lifecycle).toBe("active");
    await answer(cardId(id), text("Ann"));
    await eventually(() => expect(child("n0").lifecycle).toBe("completed"));
  });

  it("leaves its place in a full wave, and runs again although the wave is full", async () => {
    fx.fake.script(Array.from({ length: DEFAULT_BUILD_CAP + 2 }, () => HELD));
    await propose(DEFAULT_BUILD_CAP + 2, "discuss");
    const next = `n${DEFAULT_BUILD_CAP}`;
    const { id } = child("n0");
    await eventually(() => expect(messagesTo(fx, child("n5").id)).toHaveLength(1));
    expect(child(next).lifecycle).toBe("draft");

    await call("ask_user", { question: "What name?" }, id);
    fx.fake.release({ sessionId: child("n0").sessionId ?? fail() });
    await eventually(() => expect(messagesTo(fx, child(next).id)).toEqual([`Do ${next}.`]));
    expect(child(`n${DEFAULT_BUILD_CAP + 1}`).lifecycle).toBe("draft");

    await answer(cardId(id), text("Ann"));
    await eventually(() => expect(last(id)).toContain("Ann"));
    expect(child(`n${DEFAULT_BUILD_CAP + 1}`).lifecycle).toBe("draft");
  });

  it("shows needs_you once its turn ended", async () => {
    const readModel = createReadModel({ ...fx, waits: fx.nodes.waits });
    fx.fake.script([HELD]);
    await propose(1);
    const { id } = child("n0");
    await eventually(() => expect(messagesTo(fx, id)).toHaveLength(1));
    await call("ask_user", { question: "What name?" }, id);
    expect((await readModel.header(id))?.status).toEqual({ kind: "building" });
    fx.fake.release({ sessionId: child("n0").sessionId ?? fail() });
    await eventually(async () =>
      expect((await readModel.header(id))?.status).toEqual({
        kind: "needs_you",
        cause: "ask_user",
      }),
    );
  });
});

function fail(): never {
  throw new Error("expected a session");
}
