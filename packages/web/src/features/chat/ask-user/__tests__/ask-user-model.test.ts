import { assistantRow, pulledRow, toolCall } from "@/mocks/row-builder";
import { userEntry } from "@/mocks/thread-fixtures";
import type { ToolCallView } from "@pi-canopy/shared/transcript/transcript-parts";
import type { AskUserQuestion } from "@pi-canopy/shared/canopy-tools/ask-user";
import { describe, expect, it } from "vitest";
import { questionsIn } from "../ask-user";
import {
  askedArgs,
  canSend,
  formatAnswers,
  parseAnswers,
  readAnswers,
  type Answer,
} from "../ask-user-answers";

function ask(seq: number, callId: string, name = "ask_user") {
  return assistantRow({
    seq,
    parts: [toolCall({ id: callId, name, args: { question: "Q?" } })],
  });
}

describe("the open question", () => {
  it("is the newest ask_user or ask_user_question call with no user message after it", () => {
    expect(questionsIn([userEntry(1, "go"), ask(2, "a"), ask(3, "b")]).open).toBe("b");
    expect(questionsIn([ask(1, "a", "ask_user_question")]).open).toBe("a");
  });

  it("is undefined once the user replied, or when nothing asked", () => {
    expect(questionsIn([ask(1, "a"), userEntry(2, "yes")]).open).toBeUndefined();
    expect(questionsIn([userEntry(1, "go")]).open).toBeUndefined();
  });

  it("still waits for the user after another node's message", () => {
    const report = pulledRow({
      seq: 2,
      via: "roll_up",
      fromThreadId: "t-1",
      title: "Child",
      summary: "Done.",
    });
    expect(questionsIn([ask(1, "a"), report]).open).toBe("a");
    expect([...questionsIn([ask(1, "a"), report, userEntry(3, "yes")]).answers]).toEqual([
      ["a", "yes"],
    ]);
  });
});

describe("answers from the cards core shows", () => {
  const two = (seq: number, callId: string, name: string) =>
    assistantRow({
      seq,
      parts: [toolCall({ id: callId, name: "ask_user", args: { question: name } })],
    });

  it("answers only the call it is for, and is not drawn a second time", () => {
    const first = userEntry(3, "**A?**\nYes");
    const rows = [two(1, "a", "A?"), two(2, "b", "B?"), first];
    const state = questionsIn(rows);
    expect(state.open).toBe("b");
    expect([...state.answers]).toEqual([["a", "**A?**\nYes"]]);
    expect([...state.inCard]).toEqual([first.key]);
  });

  it("keeps an ordinary message in the chat", () => {
    const state = questionsIn([two(1, "a", "A?"), userEntry(2, "Yes")]);
    expect([...state.inCard]).toEqual([]);
  });

  it("reads options and typed answers", () => {
    const question = (text: string): AskUserQuestion => ({
      question: text,
      header: "H",
      options: [
        { label: "Node", description: "" },
        { label: "Bun", description: "" },
      ],
      multiSelect: false,
    });
    const questions = [question("A?"), question("B?")];
    expect(readAnswers(questions, "**A?**\nBun\n\n**B?**\nDeno.\n\nIt is fine.")).toEqual([
      { labels: ["Bun"], note: "" },
      { labels: [], note: "Deno.\n\nIt is fine." },
    ]);
    expect(readAnswers(questions, "**A?**\nBun")).toBeUndefined();
  });
});

describe("answers in the chat", () => {
  it("maps each answered call to the next user message's text", () => {
    const rows = [ask(1, "a"), ask(2, "b"), userEntry(3, "both"), ask(4, "c")];
    const { answers } = questionsIn(rows);
    expect([...answers]).toEqual([
      ["a", "both"],
      ["b", "both"],
    ]);
  });
});

describe("askedArgs", () => {
  const call = (args: ToolCallView["args"]): ToolCallView =>
    toolCall({ id: "c1", name: "ask_user", args });

  it("reads the legacy question from the arguments", () => {
    expect(askedArgs(call({ question: "  Which host?  " }))).toEqual({
      question: "Which host?",
    });
    expect(askedArgs(call({}))).toBeUndefined();
    expect(askedArgs(call({ question: 3 }))).toBeUndefined();
  });

  it("reads structured questions and refuses ones the tool would refuse", () => {
    const questions = [
      {
        question: "Which?",
        header: "Pick",
        options: [
          { label: "A", description: "" },
          { label: "B", description: "" },
        ],
      },
    ];
    expect(askedArgs(call({ questions }))).toEqual({
      questions: [{ ...questions[0], multiSelect: false }],
    });
    const reserved = [{ ...questions[0], options: [{ label: "Other", description: "" }] }];
    expect(askedArgs(call({ questions: reserved }))).toBeUndefined();
  });
});

describe("the answer format", () => {
  const option = (label: string) => ({ label, description: "" });
  const questions: AskUserQuestion[] = [
    {
      question: "Which library?",
      header: "Library",
      options: [option("date-fns, v3 (Recommended)"), option("dayjs")],
      multiSelect: false,
    },
    {
      question: "Which features?",
      header: "Features",
      options: [option("Parse"), option("Format"), option("Zones")],
      multiSelect: true,
    },
  ];

  const pick = (labels: string[], note = ""): Answer => ({ labels, note });
  const none = pick([]);

  it("writes one line per question, multi-select labels in option order", () => {
    const answers = [pick(["date-fns, v3 (Recommended)"]), pick(["Zones", "Parse"])];
    const text = formatAnswers(questions, answers);
    expect(text).toBe(
      '"Which library?"="date-fns, v3 (Recommended)"\n"Which features?"="Parse, Zones"',
    );
    expect(parseAnswers(questions, text)).toEqual([
      pick(["date-fns, v3 (Recommended)"]),
      pick(["Parse", "Zones"]),
    ]);
  });

  it("adds a note after the labels, on one line", () => {
    const text = formatAnswers(questions, [
      pick(["dayjs"], "  small bundle\nplease "),
      pick(["Parse"]),
    ]);
    expect(text).toBe(
      '"Which library?"="dayjs". user notes: small bundle please.\n"Which features?"="Parse"',
    );
    expect(parseAnswers(questions, text)).toEqual([
      pick(["dayjs"], "small bundle please"),
      pick(["Parse"]),
    ]);
  });

  it("does not double the period when a note already ends a sentence", () => {
    const text = formatAnswers(questions, [pick(["dayjs"], "Keep it small."), pick([], "Why?")]);
    expect(text).toBe(
      '"Which library?"="dayjs". user notes: Keep it small.\n"Which features?"="(no option)". user notes: Why?',
    );
    expect(parseAnswers(questions, text)).toEqual([
      pick(["dayjs"], "Keep it small"),
      pick([], "Why?"),
    ]);
  });

  it('writes "(no option)" for a question with only a note', () => {
    const text = formatAnswers(questions, [pick(["dayjs"]), pick([], "None of these")]);
    expect(text).toBe(
      '"Which library?"="dayjs"\n"Which features?"="(no option)". user notes: None of these.',
    );
    expect(parseAnswers(questions, text)).toEqual([pick(["dayjs"]), pick([], "None of these")]);
  });

  it("names unanswered questions on a closing line", () => {
    const text = formatAnswers(questions, [pick(["dayjs"]), none]);
    expect(text).toBe('"Which library?"="dayjs"\nunanswered: "Which features?".');
    expect(parseAnswers(questions, text)).toEqual([pick(["dayjs"]), none]);
    const first = formatAnswers(questions, [none, pick(["Parse"])]);
    expect(first).toBe('"Which features?"="Parse"\nunanswered: "Which library?".');
    expect(parseAnswers(questions, first)).toEqual([none, pick(["Parse"])]);
  });

  it("reads an old message without notes or an unanswered line", () => {
    expect(
      parseAnswers(questions, '"Which library?"="dayjs"\n"Which features?"="Format, Zones"'),
    ).toEqual([pick(["dayjs"]), pick(["Format", "Zones"])]);
  });

  it("reads anything else as a typed answer", () => {
    expect(parseAnswers(questions, "Use dayjs for everything")).toBeUndefined();
    expect(parseAnswers(questions, '"Which library?"="moment"\n"Which features?"="Parse"')).toBe(
      undefined,
    );
    expect(parseAnswers(questions, '"Which library?"="dayjs"')).toBeUndefined();
    expect(
      parseAnswers(questions, '"Which library?"="dayjs"\nunanswered: "Which features?". Thanks'),
    ).toBeUndefined();
  });

  it("can send once a question has an option or a note", () => {
    expect(canSend([none, none])).toBe(false);
    expect(canSend([none, pick([], "  \n ")])).toBe(false);
    expect(canSend([none, pick(["Parse"])])).toBe(true);
    expect(canSend([pick([], "just a note"), none])).toBe(true);
  });
});
