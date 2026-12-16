/**
 * The open question card: per question, the answer buttons, a "Type my own answer" row that opens
 * a textarea in place, and a note once an option is picked; then Send answers. With two or more
 * questions it shows them one at a time (steps, the default) or as a stacked list; the choice is
 * remembered in `localStorage`. A pick never moves on: only Next, Previous and the question chips
 * change the step. The draft is kept in `sessionStorage` until the answer is sent.
 */
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import type { AskUserQuestion as Question } from "@pi-canopy/shared/contract/canopy-tools/ask-user";
import { CheckIcon, ListIcon, SquareIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSendMessage } from "../composer/queries";
import { canSend, formatAnswers, isAnswered, NO_ANSWER, type Answer } from "./ask-user-answers";
import {
  clearDraft,
  readDraft,
  readView,
  writeDraft,
  writeView,
  type AskUserView,
} from "./ask-user-draft";
import { OptionButtons } from "./option-buttons";
import { QuestionCard, QuestionHead } from "./question-parts";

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
  useEffect(() => {
    if (!focusHeading.current) return;
    focusHeading.current = false;
    headingRef.current?.focus({ preventScroll: true });
  }, [step]);

  function goTo(next: number, { focus }: { focus: boolean }) {
    focusHeading.current = focus;
    setDraft((each) => ({ ...each, step: Math.min(Math.max(next, 0), last) }));
  }

  function update(index: number, next: Answer) {
    setDraft((each) => ({
      ...each,
      answers: each.answers.map((answer, at) => (at === index ? next : answer)),
    }));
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

  /** ⌘/Ctrl+Enter in an own answer: Next, or Send answers on the last step and in a list. */
  function submit() {
    if (stepped && step < last) goTo(step + 1, { focus: true });
    else if (!busy && canSend(answers)) deliver();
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
          answer={answers[index] ?? NO_ANSWER}
          disabled={busy}
          onChange={(answer) => update(index, answer)}
          onSubmit={submit}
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
