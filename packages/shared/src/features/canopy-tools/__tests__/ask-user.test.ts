import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AskUserArgsSchema, AskUserToolInputSchema, isAskUserToolName } from "../ask-user";

const option = (label: string) => ({ label, description: `${label} means this.` });
const question = (overrides: Record<string, unknown> = {}) => ({
  question: "Which library?",
  header: "Library",
  options: [option("date-fns (Recommended)"), option("dayjs")],
  ...overrides,
});

function errorOf(input: unknown): string {
  const parsed = AskUserArgsSchema.safeParse(input);
  if (parsed.success) throw new Error("expected a refusal");
  return z.prettifyError(parsed.error);
}

describe("AskUserArgsSchema", () => {
  it("parses the legacy single question", () => {
    expect(AskUserArgsSchema.parse({ question: " Which branch? " })).toEqual({
      question: "Which branch?",
    });
  });

  it("parses structured questions and defaults multiSelect to false", () => {
    const parsed = AskUserArgsSchema.parse({
      questions: [question(), question({ question: "Which features?", multiSelect: true })],
    });
    expect(parsed).toEqual({
      questions: [
        { ...question(), multiSelect: false },
        { ...question({ question: "Which features?" }), multiSelect: true },
      ],
    });
    // The parsed value is what the tool stores in `details`; it parses again unchanged.
    expect(AskUserArgsSchema.parse(parsed)).toEqual(parsed);
  });

  it("refuses a header over 16 characters", () => {
    expect(errorOf({ questions: [question({ header: "A header that is too long" })] })).toContain(
      "A header has at most 16 characters",
    );
  });

  it("refuses fewer than 2 or more than 4 options", () => {
    const one = errorOf({ questions: [question({ options: [option("Only")] })] });
    expect(one).toContain("Each question needs 2-4 options.");
    const five = errorOf({
      questions: [question({ options: ["a", "b", "c", "d", "e"].map(option) })],
    });
    expect(five).toContain("Each question needs 2-4 options.");
  });

  it("refuses the reserved labels, ignoring case", () => {
    for (const label of ["Other", "other", "Type something.", "Next"]) {
      expect(
        errorOf({ questions: [question({ options: [option("A"), option(label)] })] }),
      ).toContain("Option label is reserved (Other, Type something., Next)");
    }
  });

  it("refuses a label over 60 characters, repeated labels and repeated questions", () => {
    expect(
      errorOf({ questions: [question({ options: [option("A"), option("x".repeat(61))] })] }),
    ).toContain("at most 60 characters");
    expect(errorOf({ questions: [question({ options: [option("A"), option("A")] })] })).toContain(
      "Option labels must be unique",
    );
    expect(errorOf({ questions: [question(), question()] })).toContain(
      "Question text must be unique",
    );
  });

  it("refuses 0 or 5 questions, both shapes at once, neither, and unknown fields", () => {
    expect(errorOf({ questions: [] })).toContain("Pass 1-4 questions.");
    const five = [1, 2, 3, 4, 5].map((n) => question({ question: `Q${n}?` }));
    expect(errorOf({ questions: five })).toContain("Pass 1-4 questions.");
    expect(errorOf({ question: "Q?", questions: [question()] })).toContain("not both");
    expect(errorOf({})).toContain("not both and not neither");
    expect(errorOf({ question: "Q?", extra: 1 })).toContain("extra");
  });

  it("offers the model one object schema with both fields and the route", () => {
    const schema = z.toJSONSchema(AskUserArgsSchema, { io: "input" });
    expect(schema.type).toBe("object");
    expect(Object.keys(schema.properties ?? {})).toEqual(["question", "questions", "for"]);
  });

  it("leaves the retired `for` out of the tool parameters (tree workflow C5a)", () => {
    const schema = z.toJSONSchema(AskUserToolInputSchema, { io: "input" });
    expect(Object.keys(schema.properties ?? {})).toEqual(["question", "questions"]);
  });

  it("parses details stored with the retired `for` and drops it (tree workflow C5a)", () => {
    expect(AskUserArgsSchema.parse({ question: "Which tab?", for: "parent" })).toEqual({
      question: "Which tab?",
    });
    expect(AskUserArgsSchema.parse({ question: "Which tab?" })).toEqual({ question: "Which tab?" });
    expect(AskUserArgsSchema.safeParse({ question: "Which tab?", for: "driver" }).success).toBe(
      false,
    );
  });
});

describe("isAskUserToolName", () => {
  it("accepts ask_user and ask_user_question only", () => {
    expect(isAskUserToolName("ask_user")).toBe(true);
    expect(isAskUserToolName("ask_user_question")).toBe(true);
    expect(isAskUserToolName("read")).toBe(false);
  });
});
