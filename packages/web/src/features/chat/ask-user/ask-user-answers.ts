/**
 * The answers to an `ask_user` call (`@pi-canopy/shared/threads/ask-user`): what the card sends,
 * and how it reads the user's reply back. The reply is a normal user message in the pi CLI
 * `ask_user_question` answer format, one line per question: `"<question>"="<label>"`, with
 * multi-select labels joined by `, ` in option order.
 */
import {
  AskUserArgsSchema,
  type AskUserArgs,
  type AskUserQuestion,
} from "@pi-canopy/shared/threads/ask-user";
import type { ToolCallPart, ToolResultMessage } from "../transcript/transcript-model";

/**
 * The call's parsed arguments: the stored `details` (the tool's parse) first, then the call's own
 * arguments. Undefined when neither parses, such as a call the tool refused; the transcript then
 * shows it as a plain tool row.
 */
export function askedArgs(
  call: ToolCallPart,
  result: ToolResultMessage | undefined,
): AskUserArgs | undefined {
  const fromResult = AskUserArgsSchema.safeParse(result?.details);
  if (fromResult.success) return fromResult.data;
  const fromCall = AskUserArgsSchema.safeParse(call.arguments);
  return fromCall.success ? fromCall.data : undefined;
}

/** The chosen labels per question, in question order. */
export type Picks = readonly (readonly string[])[];

/** `labels` in the order the question lists its options; unknown labels are dropped. */
function inOptionOrder(question: AskUserQuestion, labels: readonly string[]): string[] {
  const chosen = new Set(labels);
  return question.options.flatMap((option) => (chosen.has(option.label) ? [option.label] : []));
}

/** One `"<question>"="<labels>"` line per question. */
export function formatAnswers(questions: readonly AskUserQuestion[], picks: Picks): string {
  return questions
    .map(
      (question, index) =>
        `"${question.question}"="${inOptionOrder(question, picks[index] ?? []).join(", ")}"`,
    )
    .join("\n");
}

/** Every question has at least one label chosen. */
export function isComplete(questions: readonly AskUserQuestion[], picks: Picks): boolean {
  return questions.every((_, index) => (picks[index]?.length ?? 0) > 0);
}

/** The label sets a question can be answered with: one label, or any non-empty subset. */
function answerChoices(question: AskUserQuestion): string[][] {
  const labels = question.options.map((option) => option.label);
  if (!question.multiSelect) return labels.map((label) => [label]);
  const subsets: string[][] = [];
  for (let mask = 1; mask < 1 << labels.length; mask++) {
    subsets.push(labels.filter((_, bit) => (mask & (1 << bit)) !== 0));
  }
  return subsets;
}

/**
 * The labels `text` chose, per question, when it is exactly the answer format for these
 * questions; undefined for anything else (the user typed their own answer).
 */
export function parseAnswers(
  questions: readonly AskUserQuestion[],
  text: string,
): string[][] | undefined {
  let rest = text.trim();
  const picks: string[][] = [];
  for (const [index, question] of questions.entries()) {
    const prefix = `"${question.question}"="`;
    if (!rest.startsWith(prefix)) return undefined;
    rest = rest.slice(prefix.length);
    const last = index === questions.length - 1;
    const match = answerChoices(question).find((labels) => {
      const line = `${labels.join(", ")}"`;
      return last ? rest === line : rest.startsWith(`${line}\n`);
    });
    if (match === undefined) return undefined;
    picks.push(match);
    rest = rest.slice(`${match.join(", ")}"`.length + (last ? 0 : 1));
  }
  return picks;
}
