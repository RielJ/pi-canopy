import { describe, expect, it } from "vitest";
import { CardAnswerSchema, DecisionCardSchema, isAnswerableCard } from "../cards";
import { AnswerCardResponseSchema, CardParamsSchema } from "../project-cards";

const prompt = {
  kind: "prompt",
  key: "card:5",
  id: "5",
  origin: "harness",
  prompt: { kind: "confirm", title: "Push the branch?", message: "" },
  createdAt: 1,
};

describe("PromptCard", () => {
  it("parses a harness prompt with a string id and is answerable", () => {
    const card = DecisionCardSchema.parse(prompt);
    expect(isAnswerableCard(card)).toBe(true);
  });

  it("rejects the old numeric id and `source`", () => {
    expect(DecisionCardSchema.safeParse({ ...prompt, id: 5 }).success).toBe(false);
    const { origin: _origin, ...rest } = prompt;
    expect(DecisionCardSchema.safeParse({ ...rest, source: "extension" }).success).toBe(false);
  });

  it("rejects a harness-specific prompt kind", () => {
    const askUser = { ...prompt, prompt: { kind: "ask_user", args: { question: "Why?" } } };
    expect(DecisionCardSchema.safeParse(askUser).success).toBe(false);
  });
});

describe("card answers", () => {
  it("take a string card id and say how the answer was delivered", () => {
    expect(CardParamsSchema.parse({ cardId: "c12" })).toEqual({ cardId: "c12" });
    const response = { answer: { kind: "confirm", value: true }, delivery: "queued" };
    expect(AnswerCardResponseSchema.parse(response)).toEqual(response);
  });

  it("reject an unknown delivery and an `ask_user` answer", () => {
    expect(
      AnswerCardResponseSchema.safeParse({ answer: { kind: "reject" }, deliveredLive: true })
        .success,
    ).toBe(false);
    expect(CardAnswerSchema.safeParse({ kind: "ask_user", answers: ["a"] }).success).toBe(false);
  });
});

describe("DecisionCardSchema", () => {
  it("discriminates approval and outsideRead cards on kind", () => {
    const approval = DecisionCardSchema.parse({
      kind: "approval",
      key: "card:1",
      id: "ap1",
      callId: "c1",
      tool: "bash",
      reason: "writes outside",
      detail: "rm -rf x",
      grants: ["15m"],
    });
    const outside = DecisionCardSchema.parse({
      kind: "outsideRead",
      key: "card:2",
      callId: "c2",
      path: "/etc/hosts",
      dir: "/etc",
    });
    expect([approval.kind, outside.kind]).toEqual(["approval", "outsideRead"]);
  });

  it("rejects an unknown card kind", () => {
    expect(DecisionCardSchema.safeParse({ kind: "owner", key: "k" }).success).toBe(false);
  });

  it("rejects an outsideRead card without a path", () => {
    expect(
      DecisionCardSchema.safeParse({ kind: "outsideRead", key: "k", callId: "c", dir: "/etc" })
        .success,
    ).toBe(false);
  });
});
