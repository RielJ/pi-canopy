/**
 * The open question card: the answer buttons, a note per question, "Type my own answer" and Send
 * answers. With two or more questions it shows them one at a time (steps, the default) or as a
 * stacked list; the choice is remembered in `localStorage`. The draft is kept in `sessionStorage`
 * until the answer is sent.
 */
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import type { AskUserQuestion as Question } from "@pi-canopy/shared/threads/ask-user";
import { CheckIcon, ListIcon, SquareIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { focusComposer } from "../composer/composer-textbox";
import { useSendMessage } from "../composer/queries";
import { canSend, formatAnswers, isAnswered, type Answer } from "./ask-user-answers";
import {
  clearDraft,
  readDraft,
  readView,
  writeDraft,
  writeView,
  type AskUserView,
} from "./ask-user-draft";
import { OptionButtons } from "./option-buttons";
import { QuestionNote } from "./question-note";
import { QuestionCard, QuestionHead } from "./question-parts";

/** Long enough to see the tapped option selected before the next question slides in. */
const ADVANCE_MS = 150;

export function AnswerForm({
  threadId,
  callId,
  labelId,
  questions,
}: {
  threadId: string;
  callId: string;
  labelId: string;
  questions: readonly Question[];
}) {
  const send = useSendMessage(threadId);
  const [draft, setDraft] = useState(() => readDraft(callId, questions));
  const [view, setView] = useState<AskUserView>(readView);
  const headingRef = useRef<HTMLParagraphElement>(null);
  const focusHeading = useRef(false);
  const advance = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { answers, step } = draft;
  const stepped = questions.length > 1 && view === "steps";
  const last = questions.length - 1;
  const busy = send.isPending || send.isSuccess;

  useEffect(() => {
    if (!send.isSuccess) writeDraft(callId, draft);
  }, [callId, draft, send.isSuccess]);
  useEffect(() => {
    if (send.isSuccess) clearDraft(callId);
  }, [callId, send.isSuccess]);
  useEffect(() => () => clearTimeout(advance.current), []);
  useEffect(() => {
    if (!focusHeading.current) return;
    focusHeading.current = false;
    headingRef.current?.focus({ preventScroll: true });
  }, [step]);

  function goTo(next: number, { focus }: { focus: boolean }) {
    clearTimeout(advance.current);
    focusHeading.current = focus;
    setDraft((each) => ({ ...each, step: Math.min(Math.max(next, 0), last) }));
  }

  function update(index: number, change: Partial<Answer>) {
    setDraft((each) => ({
      ...each,
      answers: each.answers.map((answer, at) => (at === index ? { ...answer, ...change } : answer)),
    }));
  }

  function choose(index: number, question: Question, labels: string[]) {
    update(index, { labels });
    // A single-select tap moves on, except on the last question; multi-select never does.
    if (stepped && !question.multiSelect && index < last) {
      clearTimeout(advance.current);
      advance.current = setTimeout(() => goTo(index + 1, { focus: false }), ADVANCE_MS);
    }
  }

  function toggleView() {
    const next = view === "steps" ? "list" : "steps";
    setView(next);
    writeView(next);
  }

  function deliver() {
    // The call id makes the request id, so a second tap or a retry sends the answer once.
    send.mutate({
      text: formatAnswers(questions, answers),
      images: [],
      requestId: `ask-user:${callId}`.slice(0, 200),
    });
  }

  function block(index: number, question: Question, isStep: boolean) {
    return (
      <div
        key={question.question}
        className={
          isStep
            ? "flex min-w-0 flex-col gap-2 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:animation-duration-150"
            : "flex min-w-0 flex-col gap-2"
        }
      >
        <QuestionHead question={question} textRef={isStep ? headingRef : undefined} />
        {question.multiSelect ? (
          <p className="text-xs text-muted-foreground">Choose any that apply.</p>
        ) : null}
        <OptionButtons
          question={question}
          value={answers[index]?.labels ?? []}
          disabled={busy}
          onChange={(labels) => choose(index, question, labels)}
        />
        <QuestionNote
          value={answers[index]?.note ?? ""}
          disabled={busy}
          onChange={(note) => update(index, { note })}
        />
      </div>
    );
  }

  const current = questions[step];
  const sendButton = (
    <Button
      type="button"
      className="pointer-coarse:min-h-11"
      disabled={busy || !canSend(answers)}
      onClick={deliver}
    >
      {send.isPending ? <Spinner data-icon="inline-start" /> : null}
      Send answers
    </Button>
  );
  const toggleLabel = view === "steps" ? "Show as list" : "Show one at a time";
  const ToggleIcon = view === "steps" ? ListIcon : SquareIcon;

  return (
    <QuestionCard
      labelId={labelId}
      open
      title={questions.length === 1 ? "Question for you" : "Questions for you"}
      aside={
        questions.length > 1 ? (
          <div className="flex items-center gap-1">
            {stepped ? (
              <span className="text-xs text-muted-foreground tabular-nums">
                {step + 1} of {questions.length}
              </span>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={toggleLabel}
              title={toggleLabel}
              className="pointer-coarse:size-11"
              onClick={toggleView}
            >
              <ToggleIcon aria-hidden />
            </Button>
          </div>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-3">
        {stepped ? (
          <nav
            aria-label="Questions"
            className="-mx-1 flex min-w-0 gap-1.5 overflow-x-auto px-1 py-0.5"
          >
            {questions.map((question, index) => (
              <Button
                key={question.question}
                type="button"
                size="sm"
                variant={index === step ? "secondary" : "outline"}
                aria-current={index === step ? "step" : undefined}
                className="max-w-48 shrink-0 rounded-full pointer-coarse:min-h-11"
                onClick={() => goTo(index, { focus: true })}
              >
                {isAnswered(answers[index]) ? (
                  <CheckIcon aria-hidden data-icon="inline-start" />
                ) : null}
                <span className="truncate">{question.header}</span>
                {isAnswered(answers[index]) ? <span className="sr-only">(answered)</span> : null}
              </Button>
            ))}
          </nav>
        ) : null}
        {stepped && current !== undefined
          ? block(step, current, true)
          : questions.map((question, index) => block(index, question, false))}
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
          {stepped ? (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                className="pointer-coarse:min-h-11"
                disabled={busy || step === 0}
                onClick={() => goTo(step - 1, { focus: true })}
              >
                Previous
              </Button>
              {step === last ? (
                sendButton
              ) : (
                <Button
                  type="button"
                  className="pointer-coarse:min-h-11"
                  disabled={busy}
                  onClick={() => goTo(step + 1, { focus: true })}
                >
                  Next
                </Button>
              )}
            </div>
          ) : (
            sendButton
          )}
        </div>
        {send.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage(send.error)}
          </p>
        ) : null}
      </div>
    </QuestionCard>
  );
}
