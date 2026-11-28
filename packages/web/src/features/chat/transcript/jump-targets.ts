import { AskUserArgsSchema, type AskUserArgs } from "@pi-canopy/shared/threads/ask-user";
import type { ToolCallPart, ToolResultMessage, TranscriptRow } from "./transcript-model";
import { userAskOf } from "../node-messages/node-message";

/** The open `ask_user` call: the row it sits in and what it asks. */
export type OpenQuestion = {
  readonly row: number;
  /** Each question the call asks, in order; at least one. */
  readonly questions: readonly string[];
};

/** Where the header's status chip scrolls the transcript (spec §12.3, FR-31). */
export type JumpTargets = {
  readonly question: OpenQuestion | undefined;
  /** The newest failure: a failure row, or a reply that stopped on an error. */
  readonly failure: number | undefined;
};

export const NO_JUMP_TARGETS: JumpTargets = { question: undefined, failure: undefined };

/** What a call asks the user: an `ask_user` call's questions, or an `ask` routed to the user. */
function askedQuestions(
  call: ToolCallPart,
  result: ToolResultMessage | undefined,
): readonly string[] {
  const routed = userAskOf(call, result);
  let asked: AskUserArgs;
  if (routed !== undefined) asked = routed;
  else {
    const parsed = AskUserArgsSchema.safeParse(call.arguments);
    if (!parsed.success) return [];
    asked = parsed.data;
  }
  return "question" in asked ? [asked.question] : asked.questions.map((each) => each.question);
}

/** The row holding the open question `openId` (from `openQuestionId`), and the newest failure. */
export function jumpTargets(
  rows: readonly TranscriptRow[],
  openId: string | undefined,
): JumpTargets {
  let question: OpenQuestion | undefined;
  let failure: number | undefined;
  rows.forEach((row, index) => {
    if (row.kind === "failure") failure = index;
    if (row.kind !== "assistant") return;
    if (row.message.stopReason === "error") failure = index;
    if (openId === undefined) return;
    const call = row.message.content.find((part) => part.type === "toolCall" && part.id === openId);
    if (call?.type !== "toolCall") return;
    const questions = askedQuestions(call, row.results.get(call.id));
    question = { row: index, questions: questions.length > 0 ? questions : ["A question for you"] };
  });
  return { question, failure };
}

/** The waiting bar's line: "Waiting on your answer: …" or "Waiting on 2 answers: a, and b." */
export function waitingLine(question: OpenQuestion): string {
  const [first, ...rest] = question.questions;
  if (rest.length === 0) return `Waiting on your answer: ${first ?? ""}`;
  return `Waiting on ${question.questions.length} answers: ${question.questions.join(" · ")}`;
}
