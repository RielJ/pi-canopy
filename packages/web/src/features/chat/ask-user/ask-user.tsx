/**
 * Spec §12.3: in the default `ask_user` Needs-you mode the agent asks through the `ask_user` tool
 * (or `ask_user_question`, the same tool; `server/src/features/runs/ask-user.ts`). The transcript
 * draws that call as the question itself, not as a collapsed tool row.
 *
 * A legacy `{ question }` (also an `ask` routed to the user) is model-written markdown; the newest unanswered one points to the composer. A call
 * with `questions` shows one answer button per option, a note per question, and steps through the
 * questions when there are several (`answer-form.tsx`). The answer goes out as a normal user
 * message (`ask-user-answers.ts` has the format); a message typed in the composer answers every
 * question too. Once any user message follows the call, the card shows the chosen labels and
 * notes, or "Answered in chat" when that message is not in the answer format.
 */
import {
  isAskUserToolName,
  type AskUserArgs,
  type AskUserQuestion as Question,
} from "@pi-canopy/shared/threads/ask-user";
import { CheckIcon } from "lucide-react";
import { createContext, use, useId, type ReactNode } from "react";
import type { TranscriptRow } from "../transcript/transcript-model";
import { Markdown } from "../content/markdown";
import { userAskOf } from "../node-messages/node-message";
import { AnswerForm } from "./answer-form";
import { parseAnswers, type Answer } from "./ask-user-answers";
import { QuestionCard, QuestionHead } from "./question-parts";

/** The open thread's questions: which one waits for an answer, and how each was answered. */
export type AskUserState = {
  readonly threadId: string;
  /** The call id of the question still waiting for an answer; undefined when there is none. */
  readonly open: string | undefined;
  /** Per answered call id, the text of the user message that answered it ("" for one with none). */
  readonly answers: ReadonlyMap<string, string>;
};

export const AskUserContext = createContext<AskUserState | undefined>(undefined);

/** A row that answers the questions before it. Queued inputs have not reached the agent yet. */
function answerText(row: TranscriptRow): string | undefined {
  if (row.kind === "user") {
    const { content } = row.message;
    return typeof content === "string"
      ? content
      : content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
  }
  return row.kind === "synthesis" || row.kind === "pulled" ? "" : undefined;
}

/**
 * The ids of the calls in an assistant row that ask the user: `ask_user`, and an `ask` the server
 * routed to the user (the tree's messaging tool, `userAskOf`). Both end the turn and wait on you.
 */
function askCallIds(row: TranscriptRow): string[] {
  if (row.kind !== "assistant") return [];
  return row.message.content.flatMap((part) =>
    part.type === "toolCall" &&
    (isAskUserToolName(part.name) || userAskOf(part, row.results.get(part.id)) !== undefined)
      ? [part.id]
      : [],
  );
}

/** The newest `ask_user` call with no user message after it. */
export function openQuestionId(rows: readonly TranscriptRow[]): string | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row === undefined) continue;
    if (answerText(row) !== undefined) return undefined;
    const last = askCallIds(row).at(-1);
    if (last !== undefined) return last;
  }
  return undefined;
}

/** Each `ask_user` call that a later user message answered, with that message's text. */
export function questionAnswers(rows: readonly TranscriptRow[]): Map<string, string> {
  const answers = new Map<string, string>();
  let waiting: string[] = [];
  for (const row of rows) {
    const text = answerText(row);
    if (text !== undefined) {
      for (const id of waiting) answers.set(id, text);
      waiting = [];
    } else {
      waiting.push(...askCallIds(row));
    }
  }
  return answers;
}

/** What one question got, after the answer arrived: its labels and note, or "Unanswered". */
function ChosenLine({ answer }: { answer: Answer }) {
  const note = answer.note.replace(/\s*\n\s*/g, " ").trim();
  if (answer.labels.length === 0 && note === "") {
    return <p className="text-sm text-muted-foreground">Unanswered</p>;
  }
  return (
    <div className="flex min-w-0 flex-col gap-0.5 text-sm text-muted-foreground">
      {answer.labels.length === 0 ? null : (
        <p className="flex min-w-0 items-start gap-1.5">
          <CheckIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span dir="auto" className="min-w-0 wrap-anywhere">
            {answer.labels.join(", ")}
          </span>
        </p>
      )}
      {note === "" ? null : (
        <p dir="auto" className="text-pretty wrap-anywhere">
          {note}
        </p>
      )}
    </div>
  );
}

/** The options of a question nobody answered and that no longer waits (a newer one replaced it). */
function OptionList({ question }: { question: Question }) {
  return (
    <ul className="flex flex-col gap-0.5 text-sm text-muted-foreground">
      {question.options.map((option) => (
        <li key={option.label} dir="auto" className="wrap-anywhere">
          {option.label}
        </li>
      ))}
    </ul>
  );
}

function AnsweredQuestions({
  questions,
  answer,
}: {
  questions: readonly Question[];
  answer: string;
}) {
  const parsed = parseAnswers(questions, answer);
  return (
    <div className="flex flex-col gap-3" data-answered="">
      {questions.map((question, index) => {
        const chosen = parsed?.[index];
        return (
          <div key={question.question} className="flex min-w-0 flex-col gap-1.5">
            <QuestionHead question={question} />
            {chosen === undefined ? null : <ChosenLine answer={chosen} />}
          </div>
        );
      })}
      {parsed === undefined ? (
        <p className="text-sm text-muted-foreground">Answered in chat</p>
      ) : null}
    </div>
  );
}

export function AskUserQuestion({ callId, asked }: { callId: string; asked: AskUserArgs }) {
  const labelId = useId();
  const state = use(AskUserContext);
  const open = state?.open === callId;
  if ("question" in asked) {
    return (
      <QuestionCard labelId={labelId} open={open} title="Question for you">
        <Markdown text={asked.question} />
        {open ? (
          <p className="text-xs text-muted-foreground">Answer in the message box below.</p>
        ) : null}
      </QuestionCard>
    );
  }
  const { questions } = asked;
  const answer = state?.answers.get(callId);
  if (answer === undefined && open && state !== undefined) {
    return (
      <AnswerForm
        threadId={state.threadId}
        callId={callId}
        labelId={labelId}
        questions={questions}
      />
    );
  }
  let body: ReactNode;
  if (answer !== undefined) body = <AnsweredQuestions questions={questions} answer={answer} />;
  else {
    body = (
      <div className="flex flex-col gap-3">
        {questions.map((question) => (
          <div key={question.question} className="flex min-w-0 flex-col gap-1.5">
            <QuestionHead question={question} />
            <OptionList question={question} />
          </div>
        ))}
      </div>
    );
  }
  return (
    <QuestionCard
      labelId={labelId}
      open={open}
      title={questions.length === 1 ? "Question for you" : "Questions for you"}
    >
      {body}
    </QuestionCard>
  );
}
