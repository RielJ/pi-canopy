/**
 * The cards a Terminal tab's agent waits on (option1-rewrite.md, "Decision mode"): extension
 * dialogs (`select`, `confirm`, `input`, `editor`) and approvals. They replace the composer as a
 * stepper, one card at a time: "Agent is waiting · 1 of 3", the card, then Skip for now and Write
 * instead. Once every card is skipped (or Write instead is chosen) the composer returns with a
 * hint line whose Review reopens the stepper. Nothing is pinned under the transcript. A card
 * raised after that opens the stepper again.
 */
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api/errors";
import { type Card, type CardAnswer, CardSchema } from "@pi-canopy/shared/engine/cards";
import { PauseIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { z } from "zod";
import { useAnswerCard } from "./queries";

const CardsDocSchema = z.object({ cards: z.array(CardSchema) });

/** The open cards in the tab's `canopy.cards` doc, oldest first; none when absent or invalid. */
export function cardsOf(doc: unknown): Card[] {
  const parsed = CardsDocSchema.safeParse(doc);
  return parsed.success ? parsed.data.cards.filter((card) => card.status.state === "open") : [];
}

/**
 * The stepper's cards: the open ones the user has not set aside. Write instead sets aside every
 * card open at that moment, so a card raised later still brings the stepper back.
 */
export function stepperCards(cards: readonly Card[], skipped: ReadonlySet<number>): Card[] {
  return cards.filter((card) => !skipped.has(card.id));
}

/** The stepper in place of the composer. */
export function CardStepper({
  cards,
  total,
  onSkip,
  onWrite,
}: {
  /** The cards still to decide, current first. */
  cards: readonly Card[];
  /** Every open card, for "1 of 3". */
  total: number;
  onSkip: (card: Card) => void;
  onWrite: () => void;
}) {
  const card = cards[0];
  if (card === undefined) return null;
  return (
    <StepperFrame
      position={total - cards.length + 1}
      total={total}
      onSkip={() => onSkip(card)}
      onWrite={onWrite}
    >
      {/* A new card gets fresh form state. */}
      <CardBody key={card.id} card={card} />
    </StepperFrame>
  );
}

/**
 * The stepper's frame in place of the composer: "Agent is waiting · 1 of 3", Skip for now and
 * Write instead, then the current item's body. The chat's decision stepper uses it too.
 */
export function StepperFrame({
  position,
  total,
  onSkip,
  onWrite,
  children,
}: {
  /** 1-based place of the current item among `total`. */
  position: number;
  total: number;
  onSkip: () => void;
  onWrite: () => void;
  children: ReactNode;
}) {
  const labelId = useId();
  return (
    <section
      aria-labelledby={labelId}
      data-role="card-stepper"
      className="overflow-hidden rounded-xl border border-primary/50 bg-card shadow-sm"
    >
      <header className="flex min-w-0 items-center gap-2 border-b px-3 py-1.5 text-xs">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-status-attention" />
        <span id={labelId} className="font-medium text-status-attention">
          Agent is waiting
        </span>
        {total > 1 ? (
          <span className="text-muted-foreground tabular-nums">
            · {position} of {total}
          </span>
        ) : null}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <Button type="button" variant="ghost" size="xs" className="text-primary" onClick={onSkip}>
            Skip for now
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-muted-foreground"
            onClick={onWrite}
          >
            Write instead
          </Button>
        </span>
      </header>
      {children}
    </section>
  );
}

/** Under the composer's toolbar row: the cards the user set aside, and a way back to them. */
export function DeferredHint({ count, onReview }: { count: number; onReview: () => void }) {
  return (
    <p
      role="status"
      className="mx-auto mb-1.5 flex w-full max-w-3xl items-center gap-1.5 px-5 text-xs text-muted-foreground"
    >
      <PauseIcon aria-hidden className="size-3.5 shrink-0" />
      <span>{count} waiting on you · the agent stays paused</span>
      <Button
        type="button"
        variant="link"
        size="xs"
        className="h-auto px-1 text-xs"
        onClick={onReview}
      >
        Review
      </Button>
    </p>
  );
}

/** One card's prompt and its answer controls. `onAnswered` runs when the user sends an answer. */
export function CardBody({
  card,
  onAnswered,
}: {
  card: Card;
  onAnswered?: (answer: CardAnswer) => void;
}) {
  const answer = useAnswerCard(card.id);
  const busy = answer.isPending || answer.isSuccess;
  const send = (value: CardAnswer) => {
    if (busy) return;
    // Not in `mutate`'s onSuccess: the card can unmount first, and its callbacks then never run.
    onAnswered?.(value);
    answer.mutate(value);
  };
  const reject = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="text-muted-foreground"
      disabled={busy}
      onClick={() => send({ kind: "reject" })}
    >
      Reject
    </Button>
  );
  return (
    <div className="flex min-w-0 flex-col gap-2.5 p-3">
      <PromptBody card={card} busy={busy} send={send} reject={reject} />
      {answer.isError ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage(answer.error)}
        </p>
      ) : null}
    </div>
  );
}

function PromptBody({
  card,
  busy,
  send,
  reject,
}: {
  card: Card;
  busy: boolean;
  send: (answer: CardAnswer) => void;
  reject: ReactNode;
}) {
  const { prompt } = card;
  switch (prompt.kind) {
    case "select":
      return (
        <>
          <Title>{prompt.title}</Title>
          <div role="group" aria-label={prompt.title} className="flex flex-col gap-1.5">
            {prompt.options.map((option) => (
              <Button
                key={option}
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => send({ kind: "select", choice: option })}
                className="h-auto min-h-9 justify-start px-3 py-2 text-left font-normal whitespace-normal pointer-coarse:min-h-11"
              >
                {option}
              </Button>
            ))}
          </div>
          <Actions busy={busy}>{reject}</Actions>
        </>
      );
    case "confirm":
      return (
        <>
          <Title>{prompt.title}</Title>
          {prompt.message === "" ? null : (
            <p className="text-sm whitespace-pre-wrap text-muted-foreground">{prompt.message}</p>
          )}
          <Actions busy={busy}>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => send({ kind: "confirm", value: true })}
            >
              Yes
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => send({ kind: "confirm", value: false })}
            >
              No
            </Button>
          </Actions>
        </>
      );
    case "input":
    case "editor":
      return (
        <TextAnswer
          title={prompt.title}
          multiline={prompt.kind === "editor"}
          initial={prompt.kind === "editor" ? (prompt.prefill ?? "") : ""}
          placeholder={prompt.kind === "input" ? prompt.placeholder : undefined}
          busy={busy}
          onSend={(text) => send({ kind: "text", text })}
          reject={reject}
        />
      );
    case "approval":
      return (
        <>
          <Title>Approve {prompt.request.tool}?</Title>
          <p className="text-sm text-muted-foreground">{prompt.request.reason}</p>
          <pre className="max-h-40 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono text-xs whitespace-pre-wrap">
            {prompt.request.detail}
          </pre>
          <Actions busy={busy}>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => send({ kind: "approval", approve: true })}
            >
              Approve
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => send({ kind: "approval", approve: false })}
            >
              Deny
            </Button>
          </Actions>
        </>
      );
    case "ask_user": {
      // Only tree nodes ask through `ask_user`; their chat answers it. A tab can still reject.
      const questions =
        "questions" in prompt.args
          ? prompt.args.questions.map((question) => question.question)
          : [prompt.args.question];
      return (
        <>
          {questions.map((question) => (
            <Title key={question}>{question}</Title>
          ))}
          <Actions busy={busy}>{reject}</Actions>
        </>
      );
    }
    default: {
      const unreachable: never = prompt;
      return unreachable;
    }
  }
}

function TextAnswer({
  title,
  multiline,
  initial,
  placeholder,
  busy,
  onSend,
  reject,
}: {
  title: string;
  multiline: boolean;
  initial: string;
  placeholder: string | undefined;
  busy: boolean;
  onSend: (text: string) => void;
  reject: ReactNode;
}) {
  const fieldId = useId();
  const [text, setText] = useState(initial);
  return (
    <form
      className="flex min-w-0 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSend(text);
      }}
    >
      <label htmlFor={fieldId} className="text-sm font-medium wrap-anywhere">
        {title}
      </label>
      {multiline ? (
        <Textarea
          id={fieldId}
          value={text}
          disabled={busy}
          rows={6}
          className="max-h-[50dvh] font-mono text-sm"
          onChange={(event) => setText(event.target.value)}
        />
      ) : (
        <Input
          id={fieldId}
          value={text}
          disabled={busy}
          placeholder={placeholder}
          autoComplete="off"
          onChange={(event) => setText(event.target.value)}
        />
      )}
      <Actions busy={busy}>
        <Button type="submit" size="sm" disabled={busy}>
          Send
        </Button>
        {reject}
      </Actions>
    </form>
  );
}

function Title({ children }: { children: ReactNode }) {
  return <p className="text-sm font-medium wrap-anywhere">{children}</p>;
}

function Actions({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {children}
      {busy ? <Spinner aria-label="Sending the answer" /> : null}
    </div>
  );
}
