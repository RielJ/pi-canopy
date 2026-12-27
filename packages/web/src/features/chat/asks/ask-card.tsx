import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import type { NodeAsk } from "@pi-canopy/shared/tree/tree";
import { useMutation } from "@tanstack/react-query";
import { MessageCircleQuestionIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Markdown } from "../content/markdown";

/**
 * POST /threads/:id/ask-answer. The server answers 202 and the graph drops the card once the asker
 * resumes; until then the card stays disabled.
 */
function useAnswerAsk(threadId: string, askId: string) {
  return useMutation({
    mutationKey: ["answerAsk", threadId, askId],
    mutationFn: (answer: string) =>
      contractRequest("answerAsk", { params: { id: threadId }, body: { askId, answer } }),
  });
}

/**
 * The question this node asked another node and is parked on. That node answers it, so the card
 * sits above the composer and shows no input. The user can still answer first, for example when the
 * other node is slow (C5b), but only after "Answer it myself".
 */
export function AskCard({
  threadId,
  ask,
  onAnswered,
}: {
  threadId: string;
  ask: NodeAsk;
  /** Runs when the user sends the answer. */
  onAnswered: () => void;
}) {
  const labelId = useId();
  const [isAnswering, setIsAnswering] = useState(false);
  return (
    <section
      aria-labelledby={labelId}
      data-role="ask"
      className="mx-auto mb-2 flex w-[calc(100%-2rem)] max-w-[calc(48rem-2rem)] min-w-0 flex-col rounded-xl border bg-card text-card-foreground"
    >
      <header className="flex min-w-0 items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground">
        <MessageCircleQuestionIcon aria-hidden className="size-3.5 shrink-0" />
        <p className="min-w-0 wrap-anywhere">
          <span id={labelId} className="font-medium">
            Question for {ask.toTitle}
          </span>{" "}
          · the agent answers
        </p>
        {isAnswering ? null : (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="ml-auto shrink-0 text-muted-foreground"
            onClick={() => setIsAnswering(true)}
          >
            Answer it myself
          </Button>
        )}
      </header>
      <div className="max-h-[20dvh] overflow-y-auto border-t px-3 py-2">
        <Markdown text={ask.question} />
      </div>
      {isAnswering ? (
        <AnswerForm
          threadId={threadId}
          ask={ask}
          onAnswered={onAnswered}
          onCancel={() => setIsAnswering(false)}
        />
      ) : null}
    </section>
  );
}

function AnswerForm({
  threadId,
  ask,
  onAnswered,
  onCancel,
}: {
  threadId: string;
  ask: NodeAsk;
  onAnswered: () => void;
  onCancel: () => void;
}) {
  const answerId = useId();
  const [answer, setAnswer] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // The user just asked for this input, so typing goes to it.
  useEffect(() => inputRef.current?.focus(), []);
  const send = useAnswerAsk(threadId, ask.askId);
  const busy = send.isPending || send.isSuccess;
  const text = answer.trim();
  return (
    <form
      className="flex min-w-0 flex-col gap-2 border-t p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (text === "" || busy) return;
        onAnswered();
        send.mutate(text);
      }}
    >
      <label htmlFor={answerId} className="text-xs text-muted-foreground wrap-anywhere">
        Your answer, in place of {ask.toTitle}
      </label>
      <Textarea
        id={answerId}
        ref={inputRef}
        value={answer}
        disabled={busy}
        className="max-h-40"
        onChange={(event) => setAnswer(event.target.value)}
      />
      <div className="flex items-center gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={busy || text === ""}
          className="h-9 pointer-coarse:h-11"
        >
          {busy ? <Spinner data-icon="inline-start" /> : null}
          Send my answer
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          className="h-9 pointer-coarse:h-11"
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
      {send.isError ? (
        <p role="alert" className="text-xs text-destructive wrap-anywhere">
          {`Couldn't send your answer. ${errorMessage(send.error)}`}
        </p>
      ) : null}
    </form>
  );
}
