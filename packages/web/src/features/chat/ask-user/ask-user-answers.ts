/**
 * The answers to an `ask_user` call (`@pi-canopy/shared/threads/ask-user`): what the card sends,
 * and how it reads the user's reply back. The reply is a normal user message in the pi CLI
 * `ask_user_question` answer format (`@juicesharp/rpiv-ask-user-question`, `response-envelope.ts`):
 *
 * ```
 * "<question>"="<labels joined by ', '>". user notes: <note>.
 * unanswered: "<question>", "<question>".
 * ```
 *
 * One line per answered question, labels in option order. The `. user notes: …` part appears only
 * with a note; a question with only a note reads `"(no option)"`. Questions with neither are named
 * on the closing `unanswered:` line. A note is one line: line breaks become spaces.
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

/** What one question got: the chosen option labels and an optional note ("" for none). */
export type Answer = { readonly labels: readonly string[]; readonly note: string };

/** One answer per question, in question order. */
export type Answers = readonly Answer[];

export const NO_ANSWER: Answer = { labels: [], note: "" };
const NO_OPTION = "(no option)";
const NOTES = ". user notes: ";

/** `labels` in the order the question lists its options; unknown labels are dropped. */
function inOptionOrder(question: AskUserQuestion, labels: readonly string[]): string[] {
  const chosen = new Set(labels);
  return question.options.flatMap((option) => (chosen.has(option.label) ? [option.label] : []));
}

function oneLine(note: string): string {
  return note.replace(/\s*\n\s*/g, " ").trim();
}

/** A note ends its sentence once: a closing period is added only after other text. */
function closed(note: string): string {
  return /[.!?]$/.test(note) ? note : `${note}.`;
}

/** The question has an option or a note. */
export function isAnswered(answer: Answer | undefined): boolean {
  return answer !== undefined && (answer.labels.length > 0 || oneLine(answer.note) !== "");
}

/** The card can send: at least one question has an option or a note. */
export function canSend(answers: Answers): boolean {
  return answers.some(isAnswered);
}

/** The answer message: a line per answered question, then the unanswered ones. */
export function formatAnswers(questions: readonly AskUserQuestion[], answers: Answers): string {
  const lines: string[] = [];
  const unanswered: string[] = [];
  for (const [index, question] of questions.entries()) {
    const answer = answers[index];
    if (answer === undefined || !isAnswered(answer)) {
      unanswered.push(`"${question.question}"`);
      continue;
    }
    const labels = inOptionOrder(question, answer.labels);
    const note = oneLine(answer.note);
    lines.push(
      `"${question.question}"="${labels.length === 0 ? NO_OPTION : labels.join(", ")}"` +
        (note === "" ? "" : `${NOTES}${closed(note)}`),
    );
  }
  if (unanswered.length > 0) lines.push(`unanswered: ${unanswered.join(", ")}.`);
  return lines.join("\n");
}

/** The label sets a question can be answered with: one label, or any non-empty subset. */
function answerChoices(question: AskUserQuestion): string[][] {
  const labels = question.options.map((option) => option.label);
  if (!question.multiSelect) return labels.map((label) => [label]);
  const subsets: string[][] = [];
  for (let mask = 1; mask < 1 << labels.length; mask++) {
    subsets.push(labels.filter((_, bit) => (mask & (1 << bit)) !== 0));
  }
  return [...subsets, []];
}

/** The note, if any, and what follows its line, after a closing quote. */
function readTail(rest: string): { note: string; rest: string } | undefined {
  if (rest === "" || rest.startsWith("\n")) return { note: "", rest: rest.slice(1) };
  if (!rest.startsWith(NOTES)) return undefined;
  const lineEnd = rest.indexOf("\n");
  const line = lineEnd === -1 ? rest : rest.slice(0, lineEnd);
  if (!/[.!?]$/.test(line)) return undefined;
  return {
    note: line.slice(NOTES.length, line.endsWith(".") ? -1 : undefined),
    rest: lineEnd === -1 ? "" : rest.slice(lineEnd + 1),
  };
}

/**
 * The answers `text` holds, per question, when it is exactly the answer format for these
 * questions; undefined for anything else (the user typed their own answer). Reads a message
 * without notes or an unanswered line too.
 */
export function parseAnswers(
  questions: readonly AskUserQuestion[],
  text: string,
): Answer[] | undefined {
  let rest = text.trim();
  const answers: Answer[] = [];
  const skipped: string[] = [];
  for (const question of questions) {
    const prefix = `"${question.question}"="`;
    if (!rest.startsWith(prefix)) {
      answers.push(NO_ANSWER);
      skipped.push(`"${question.question}"`);
      continue;
    }
    const body = rest.slice(prefix.length);
    let found: Answer | undefined;
    let after = "";
    for (const labels of answerChoices(question)) {
      const shown = labels.length === 0 ? NO_OPTION : labels.join(", ");
      const tail = body.startsWith(`${shown}"`)
        ? readTail(body.slice(shown.length + 1))
        : undefined;
      // A bare "(no option)" with no note is not something the card sends.
      if (tail === undefined || (labels.length === 0 && tail.note === "")) continue;
      found = { labels, note: tail.note };
      after = tail.rest;
      break;
    }
    if (found === undefined) return undefined;
    answers.push(found);
    rest = after;
  }
  const closing = skipped.length === 0 ? "" : `unanswered: ${skipped.join(", ")}.`;
  if (rest !== closing || skipped.length === questions.length) return undefined;
  return answers;
}
