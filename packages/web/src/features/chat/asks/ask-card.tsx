import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import type { OpenAskView } from "@pi-canopy/shared/journal/messaging";
import { useMutation } from "@tanstack/react-query";
import { MessageCircleQuestionIcon } from "lucide-react";
import { useId, useState } from "react";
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
 * The question this node asked another node and is parked on. The user can answer it in the other
 * node's place, for example when that node is slow or the user already knows the answer (C5b).
 */
export function AskCard({
  threadId,
  ask,
  onAnswered,
}: {
  threadId: string;
  ask: OpenAskView | undefined;
  /** Runs when the user sends the answer. */
  onAnswered?: () => void;
}) {
  const labelId = useId();
  const answerId = useId();
  const [answer, setAnswer] = useState("");
  const send = useAnswerAsk(threadId, ask?.askId ?? "");
  if (ask === undefined) return null;
  const busy = send.isPending || send.isSuccess;
  const text = answer.trim();
  return (
    <section aria-labelledby={labelId} data-role="ask" className="flex min-w-0 flex-col gap-2 p-3">
      <p id={labelId} className="flex min-w-0 items-start gap-1.5 text-sm font-medium">
        <MessageCircleQuestionIcon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 wrap-anywhere">Waiting on {ask.toTitle}</span>
      </p>
      <div className="pl-5.5">
        <Markdown text={ask.question} />
      </div>
      <form
        className="flex min-w-0 flex-col gap-2 pl-5.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (text === "" || busy) return;
          onAnswered?.();
          send.mutate(text);
        }}
      >
        <label htmlFor={answerId} className="sr-only">
          Your answer, in place of {ask.toTitle}
        </label>
        <Textarea
          id={answerId}
          value={answer}
          disabled={busy}
          placeholder={`Answer for ${ask.toTitle}…`}
          className="max-h-40"
          onChange={(event) => setAnswer(event.target.value)}
        />
        <div>
          <Button
            type="submit"
            size="sm"
            disabled={busy || text === ""}
            className="h-9 pointer-coarse:h-11"
          >
            {busy ? <Spinner data-icon="inline-start" /> : null}
            Answer
          </Button>
        </div>
      </form>
      {send.isError ? (
        <p role="alert" className="pl-5.5 text-xs text-destructive wrap-anywhere">
          {`Couldn't send your answer. ${errorMessage(send.error)}`}
        </p>
      ) : null}
    </section>
  );
}
