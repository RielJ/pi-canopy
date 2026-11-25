/**
 * Spec §12.3: in the default `ask_user` Needs-you mode the agent asks through the `ask_user` tool
 * (or `ask_user_question`, the same tool; `server/src/features/runs/ask-user.ts`). The transcript
 * draws that call as the question itself, not as a collapsed tool row.
 *
 * A legacy `{ question }` is body text; the newest unanswered one points to the composer. A call
 * with `questions` shows one answer button per option. The answer goes out as a normal user message
 * (`ask-user-answers.ts` has the format); a message typed in the composer answers every question
 * too. Once any user message follows the call, the card shows the chosen labels, or "Answered in
 * chat" when that message is not in the answer format.
 */
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { errorMessage } from "@/lib/api/errors";
import {
  isAskUserToolName,
  type AskUserArgs,
  type AskUserQuestion as Question,
} from "@pi-canopy/shared/threads/ask-user";
import { CheckIcon, MessageCircleQuestionIcon } from "lucide-react";
import { createContext, use, useId, useState, type ReactNode } from "react";
import { focusComposer } from "../composer/composer-textbox";
import { useSendMessage } from "../composer/queries";
import type { TranscriptRow } from "../transcript/transcript-model";
import { formatAnswers, isComplete, parseAnswers, type Picks } from "./ask-user-answers";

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

/** The `ask_user` call ids in an assistant row. */
function askCallIds(row: TranscriptRow): string[] {
  if (row.kind !== "assistant") return [];
  return row.message.content.flatMap((part) =>
    part.type === "toolCall" && isAskUserToolName(part.name) ? [part.id] : [],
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

function QuestionCard({
  labelId,
  open,
  title,
  children,
}: {
  labelId: string;
  open: boolean;
  title: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={labelId}
      data-role="question"
      data-open={open || undefined}
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border bg-muted/40 px-3.5 py-3 data-open:border-primary/50"
    >
      <p
        id={labelId}
        className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
      >
        <MessageCircleQuestionIcon aria-hidden className="size-3.5 shrink-0" />
        {title}
      </p>
      {children}
    </section>
  );
}

function QuestionText({ children }: { children: string }) {
  return (
    <p dir="auto" className="text-pretty whitespace-pre-wrap wrap-anywhere text-foreground">
      {children}
    </p>
  );
}

function QuestionHead({ question }: { question: Question }) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      <Badge variant="secondary" className="max-w-full">
        <span className="truncate">{question.header}</span>
      </Badge>
      <QuestionText>{question.question}</QuestionText>
    </div>
  );
}

/** The labels chosen for one question, after the answer arrived. */
function ChosenLine({ labels }: { labels: readonly string[] }) {
  return (
    <p className="flex min-w-0 items-start gap-1.5 text-sm text-muted-foreground">
      <CheckIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span dir="auto" className="min-w-0 wrap-anywhere">
        {labels.join(", ")}
      </span>
    </p>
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

function OptionButtons({
  question,
  value,
  disabled,
  onChange,
}: {
  question: Question;
  value: readonly string[];
  disabled: boolean;
  onChange: (labels: string[]) => void;
}) {
  const items = question.options.map((option) => (
    <ToggleGroupItem
      key={option.label}
      value={option.label}
      variant="outline"
      className="h-auto min-h-9 w-full flex-col items-start justify-center gap-0.5 px-3 py-2 text-left whitespace-normal select-none pointer-coarse:min-h-11 data-[state=on]:border-primary data-[state=on]:bg-primary/10"
    >
      <span dir="auto" className="wrap-anywhere">
        {option.label}
      </span>
      {option.description === "" ? null : (
        <span dir="auto" className="text-xs font-normal wrap-anywhere text-muted-foreground">
          {option.description}
        </span>
      )}
    </ToggleGroupItem>
  ));
  const shared = {
    orientation: "vertical" as const,
    spacing: 1.5,
    disabled,
    "aria-label": question.question,
    className: "w-full",
  };
  return question.multiSelect ? (
    <ToggleGroup {...shared} type="multiple" value={[...value]} onValueChange={onChange}>
      {items}
    </ToggleGroup>
  ) : (
    <ToggleGroup
      {...shared}
      type="single"
      value={value[0] ?? ""}
      // A tap on the chosen option keeps it: single-select only replaces.
      onValueChange={(label) => {
        if (label !== "") onChange([label]);
      }}
    >
      {items}
    </ToggleGroup>
  );
}

/** The open question's answer buttons, "Type my own answer" and, when needed, Send answers. */
function AnswerForm({
  threadId,
  callId,
  questions,
}: {
  threadId: string;
  callId: string;
  questions: readonly Question[];
}) {
  const send = useSendMessage(threadId);
  const [picks, setPicks] = useState<Picks>(() => questions.map(() => []));
  // One single-select question: the tap is the answer.
  const sendsOnTap = questions.length === 1 && questions[0]?.multiSelect === false;
  const busy = send.isPending || send.isSuccess;

  function deliver(answer: Picks) {
    // The call id makes the request id, so a second tap or a retry sends the answer once.
    send.mutate({
      text: formatAnswers(questions, answer),
      images: [],
      requestId: `ask-user:${callId}`.slice(0, 200),
    });
  }

  function choose(index: number, labels: string[]) {
    const next = picks.map((each, at) => (at === index ? labels : each));
    setPicks(next);
    if (sendsOnTap) deliver(next);
  }

  return (
    <div className="flex flex-col gap-3">
      {questions.map((question, index) => (
        <div key={question.question} className="flex min-w-0 flex-col gap-2">
          <QuestionHead question={question} />
          {question.multiSelect ? (
            <p className="text-xs text-muted-foreground">Choose any that apply.</p>
          ) : null}
          <OptionButtons
            question={question}
            value={picks[index] ?? []}
            disabled={busy}
            onChange={(labels) => choose(index, labels)}
          />
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          className="pointer-coarse:min-h-11"
          disabled={busy}
          onClick={focusComposer}
        >
          Type my own answer
        </Button>
        {sendsOnTap ? null : (
          <Button
            type="button"
            className="pointer-coarse:min-h-11"
            disabled={busy || !isComplete(questions, picks)}
            onClick={() => deliver(picks)}
          >
            {send.isPending ? <Spinner data-icon="inline-start" /> : null}
            Send answers
          </Button>
        )}
      </div>
      {send.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(send.error)}
        </p>
      ) : null}
    </div>
  );
}

function AnsweredQuestions({
  questions,
  answer,
}: {
  questions: readonly Question[];
  answer: string;
}) {
  const picks = parseAnswers(questions, answer);
  return (
    <div className="flex flex-col gap-3" data-answered="">
      {questions.map((question, index) => (
        <div key={question.question} className="flex min-w-0 flex-col gap-1.5">
          <QuestionHead question={question} />
          {picks === undefined ? null : <ChosenLine labels={picks[index] ?? []} />}
        </div>
      ))}
      {picks === undefined ? (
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
        <QuestionText>{asked.question}</QuestionText>
        {open ? (
          <p className="text-xs text-muted-foreground">Answer in the message box below.</p>
        ) : null}
      </QuestionCard>
    );
  }
  const { questions } = asked;
  const answer = state?.answers.get(callId);
  const title = questions.length === 1 ? "Question for you" : "Questions for you";
  let body: ReactNode;
  if (answer !== undefined) body = <AnsweredQuestions questions={questions} answer={answer} />;
  else if (open && state !== undefined) {
    body = <AnswerForm threadId={state.threadId} callId={callId} questions={questions} />;
  } else {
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
    <QuestionCard labelId={labelId} open={open} title={title}>
      {body}
    </QuestionCard>
  );
}
