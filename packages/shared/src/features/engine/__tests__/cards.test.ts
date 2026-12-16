import { describe, expect, it } from "vitest";
import {
  type Card,
  type CardAnswer,
  type CardPrompt,
  CardSchema,
  answerFits,
  cardSource,
  AnswerCardRequestSchema,
} from "../cards";

const terminal = { type: "terminal", projectId: "p1", tabId: "tt_1" } as const;

const prompts = {
  select: { kind: "select", title: "Pick", options: ["a", "b"] },
  confirm: { kind: "confirm", title: "Sure?", message: "Delete it" },
  input: { kind: "input", title: "Name" },
  editor: { kind: "editor", title: "Edit", prefill: "x" },
  approval: {
    kind: "approval",
    request: { callId: "c1", tool: "bash", reason: "outside worktree", detail: "rm x" },
  },
  ask_user: {
    kind: "ask_user",
    args: {
      questions: [
        {
          question: "Which?",
          header: "Pick",
          options: [
            { label: "One", description: "first" },
            { label: "Two", description: "second" },
          ],
        },
      ],
    },
  },
} satisfies Record<CardPrompt["kind"], unknown>;

function card(prompt: unknown, extra: Record<string, unknown> = {}): unknown {
  const kind = (prompt as { kind: CardPrompt["kind"] }).kind;
  return {
    id: 1,
    owner: terminal,
    source: cardSource(kind),
    prompt,
    status: { state: "open" },
    createdAt: 1,
    ...extra,
  };
}

describe("CardSchema", () => {
  it.each(Object.values(prompts))("accepts an open $kind card", (prompt) => {
    expect(CardSchema.safeParse(card(prompt)).success).toBe(true);
  });

  it("tags extension dialogs and canopy prompts with their source", () => {
    expect(cardSource("confirm")).toBe("extension");
    expect(cardSource("approval")).toBe("canopy");
    const wrong = { ...(card(prompts.approval) as object), source: "extension" };
    expect(CardSchema.safeParse(wrong).success).toBe(false);
  });

  it("refuses a stored answer that does not fit the card", () => {
    const answered = (answer: CardAnswer) =>
      card(prompts.select, { status: { state: "answered", answer, answeredAt: 2 } });
    expect(CardSchema.safeParse(answered({ kind: "select", choice: "b" })).success).toBe(true);
    expect(CardSchema.safeParse(answered({ kind: "select", choice: "z" })).success).toBe(false);
    expect(CardSchema.safeParse(answered({ kind: "text", text: "b" })).success).toBe(false);
    expect(CardSchema.safeParse(answered({ kind: "reject" })).success).toBe(true);
  });

  it("refuses a card with no options to select from", () => {
    expect(CardSchema.safeParse(card({ ...prompts.select, options: [] })).success).toBe(false);
  });

  it("round-trips through JSON", () => {
    const parsed: Card = CardSchema.parse(card(prompts.ask_user, { holdUntil: 99 }));
    expect(CardSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });
});

describe("answerFits", () => {
  const parse = (prompt: unknown) => CardSchema.parse(card(prompt)).prompt;

  it("matches each kind to its answer and lets reject fit all", () => {
    const fits: [CardPrompt, CardAnswer][] = [
      [parse(prompts.confirm), { kind: "confirm", value: false }],
      [parse(prompts.input), { kind: "text", text: "" }],
      [parse(prompts.editor), { kind: "text", text: "body" }],
      [parse(prompts.approval), { kind: "approval", approve: true, grant: "15m" }],
      [parse(prompts.ask_user), { kind: "ask_user", answers: ["One"] }],
    ];
    for (const [prompt, answer] of fits) {
      expect(answerFits(prompt, answer)).toBe(true);
      expect(answerFits(prompt, { kind: "reject" })).toBe(true);
    }
    expect(answerFits(parse(prompts.confirm), { kind: "text", text: "yes" })).toBe(false);
  });

  it("wants one answer per ask_user question", () => {
    const prompt = parse(prompts.ask_user);
    expect(answerFits(prompt, { kind: "ask_user", answers: ["One", "Two"] })).toBe(false);
  });
});

describe("AnswerCardRequestSchema", () => {
  it("needs a requestId and a known answer kind", () => {
    expect(
      AnswerCardRequestSchema.safeParse({ requestId: "r1", answer: { kind: "reject" } }).success,
    ).toBe(true);
    expect(AnswerCardRequestSchema.safeParse({ answer: { kind: "reject" } }).success).toBe(false);
    expect(
      AnswerCardRequestSchema.safeParse({ requestId: "r1", answer: { kind: "maybe" } }).success,
    ).toBe(false);
  });
});
