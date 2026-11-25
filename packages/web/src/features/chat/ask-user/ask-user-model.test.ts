import { createThreadSync } from "@/features/sync/thread-store";
import { assistantEntry, assistantMessage, threadView, userEntry } from "@/mocks/thread-fixtures";
import type { AskUserQuestion } from "@pi-canopy/shared/threads/ask-user";
import { describe, expect, it } from "vitest";
import { openQuestionId, questionAnswers } from "./ask-user";
import { askedArgs, formatAnswers, isComplete, parseAnswers } from "./ask-user-answers";
import { toRows, type ToolCallPart, type ToolResultMessage } from "../transcript/transcript-model";

function rowsOf(entries: readonly unknown[]) {
  const sync = createThreadSync("t1");
  sync.applyValue(threadView({ entries }));
  return toRows(sync.store.getState().items);
}

function ask(id: number, callId: string, name = "ask_user") {
  return assistantEntry(
    id,
    assistantMessage({
      content: [{ type: "toolCall", id: callId, name, arguments: { question: "Q?" } }],
    }),
  );
}

describe("openQuestionId", () => {
  it("is the newest ask_user or ask_user_question call with no user message after it", () => {
    expect(openQuestionId(rowsOf([userEntry(1, "go"), ask(2, "a"), ask(3, "b")]))).toBe("b");
    expect(openQuestionId(rowsOf([ask(1, "a", "ask_user_question")]))).toBe("a");
  });

  it("is undefined once the user replied, or when nothing asked", () => {
    expect(openQuestionId(rowsOf([ask(1, "a"), userEntry(2, "yes")]))).toBeUndefined();
    expect(openQuestionId(rowsOf([userEntry(1, "go")]))).toBeUndefined();
  });
});

describe("questionAnswers", () => {
  it("maps each answered call to the next user message's text", () => {
    const answers = questionAnswers(
      rowsOf([ask(1, "a"), ask(2, "b"), userEntry(3, "both"), ask(4, "c")]),
    );
    expect([...answers]).toEqual([
      ["a", "both"],
      ["b", "both"],
    ]);
  });
});

describe("askedArgs", () => {
  const call = (args: ToolCallPart["arguments"]): ToolCallPart => ({
    type: "toolCall",
    id: "c1",
    name: "ask_user",
    arguments: args,
  });
  const result = (details: ToolResultMessage["details"]): ToolResultMessage => ({
    role: "toolResult",
    toolCallId: "c1",
    toolName: "ask_user",
    content: [{ type: "text", text: "ok" }],
    details,
    isError: false,
    timestamp: 0,
  });

  it("reads the legacy question from the arguments or the details", () => {
    expect(askedArgs(call({ question: "  Which host?  " }), undefined)).toEqual({
      question: "Which host?",
    });
    expect(askedArgs(call({}), result({ question: "From details?" }))).toEqual({
      question: "From details?",
    });
    expect(askedArgs(call({ question: 3 }), undefined)).toBeUndefined();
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
    expect(askedArgs(call({ questions }), undefined)).toEqual({
      questions: [{ ...questions[0], multiSelect: false }],
    });
    const reserved = [{ ...questions[0], options: [{ label: "Other", description: "" }] }];
    expect(askedArgs(call({ questions: reserved }), undefined)).toBeUndefined();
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

  it("writes one line per question, multi-select labels in option order", () => {
    const text = formatAnswers(questions, [["date-fns, v3 (Recommended)"], ["Zones", "Parse"]]);
    expect(text).toBe(
      '"Which library?"="date-fns, v3 (Recommended)"\n"Which features?"="Parse, Zones"',
    );
    expect(parseAnswers(questions, text)).toEqual([
      ["date-fns, v3 (Recommended)"],
      ["Parse", "Zones"],
    ]);
  });

  it("reads anything else as a typed answer", () => {
    expect(parseAnswers(questions, "Use dayjs for everything")).toBeUndefined();
    expect(parseAnswers(questions, '"Which library?"="moment"\n"Which features?"="Parse"')).toBe(
      undefined,
    );
    expect(parseAnswers(questions, '"Which library?"="dayjs"')).toBeUndefined();
  });

  it("is complete once every question has an answer", () => {
    expect(isComplete(questions, [["dayjs"], []])).toBe(false);
    expect(isComplete(questions, [["dayjs"], ["Parse"]])).toBe(true);
  });
});
