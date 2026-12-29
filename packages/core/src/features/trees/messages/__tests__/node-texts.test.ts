import { describe, expect, it } from "vitest";
import {
  answerToAskText,
  canopyNote,
  cardAnswersText,
  conflictText,
  leadNote,
  markedDoneText,
  noteForUser,
  pullText,
  questionText,
  readNodeText,
  reportText,
} from "../node-texts";

// A title can hold what the texts use as marks.
const from = { id: "t-1", title: 'Fix "login" (part 2)' };
const words = 'Line one\n\n[canopy] quoted "x" (y)\n\n- `a.ts`';
const done = { result: "done", text: words, notChecked: [] } as const;
const pulled = { kind: "pulled", fromThreadId: from.id, title: from.title, summary: words };

describe("reading back every text canopy writes", () => {
  it.each([
    ["a report", reportText(from, done), "roll_up"],
    ["a report of a numbered node", reportText({ ...from, number: 3 }, done), "roll_up"],
    ["a node marked done", markedDoneText(from, words), "roll_up"],
    ["a pull", pullText(from, words), "pull"],
    [
      "a question",
      questionText({ from, handedFrom: null, question: words, askId: "a" }),
      "question",
    ],
    [
      "a question handed on",
      questionText({ from, handedFrom: { id: "t-2", title: "B" }, question: words, askId: "a" }),
      "question",
    ],
    [
      "a node's answer",
      answerToAskText({ by: from, question: 'Which "one"?\nMore.', answer: words }),
      "answer",
    ],
  ])("shows %s as another node's words", (_name, text, via) => {
    expect(readNodeText(text)).toEqual({ ...pulled, via });
  });

  it("shows a blocked report without the help for the parent", () => {
    const text = reportText(from, { result: "blocked", text: words, notChecked: ["CI"] });
    expect(readNodeText(text)).toEqual({
      ...pulled,
      via: "roll_up",
      summary: `**Blocked.**\n\n${words}\n\nNot checked:\n\n- CI`,
    });
  });

  it("shows the user's own answers as the user's words", () => {
    expect(readNodeText(answerToAskText({ by: null, question: "Q?", answer: words }))).toEqual({
      kind: "user",
      text: words,
    });
    const cards = cardAnswersText([
      { question: "A?", answer: "Yes" },
      { question: "B?", answer: "No" },
    ]);
    expect(readNodeText(cards)).toEqual({ kind: "user", text: "**A?**\nYes\n\n**B?**\nNo" });
  });

  it("names the files of a conflict", () => {
    expect(readNodeText(conflictText(["a.ts", "b c.ts"]))).toMatchObject({
      kind: "notice",
      notice: "merge_conflict",
      files: ["a.ts", "b c.ts"],
    });
  });

  it("shows canopy's and the lead's notes as notices", () => {
    expect(readNodeText(canopyNote("Your turn ended."))).toEqual({
      kind: "notice",
      notice: "custom",
      text: "Canopy told this node: Your turn ended.",
    });
    expect(readNodeText(leadNote({ kind: "moved by", title: "Lead", text: "Go." }))).toMatchObject({
      text: 'Moved by "Lead": Go.',
    });
    expect(
      readNodeText(leadNote({ kind: "update from", title: "Lead", text: "New.\n\nMore." })),
    ).toMatchObject({ text: 'Update from "Lead": New.\n\nMore.' });
  });

  it("drops the mark of each note when several go together", () => {
    expect(noteForUser(`${canopyNote("One.")}\n\n${canopyNote("Two.")}`)).toBe(
      "Canopy told this node: One.\n\nTwo.",
    );
  });

  it("leaves a brief as it is", () => {
    expect(readNodeText("Build the parser.")).toEqual({ kind: "user", text: "Build the parser." });
  });
});
