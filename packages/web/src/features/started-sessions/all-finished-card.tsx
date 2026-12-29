/**
 * Every session this one started is finished, says its agent or canopy. The user confirms, which
 * closes it, or puts the card away.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FlagIcon } from "lucide-react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Markdown } from "@/features/chat/content/markdown";
import { contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";

export function AllFinishedCard({ threadId, summary }: { threadId: string; summary: string }) {
  const id = useId();
  const requestId = useRequestId();
  const queryClient = useQueryClient();
  const answer = useMutation({
    mutationFn: (route: "confirmFeatureComplete" | "dismissFeatureComplete") => {
      const request = requestId(`${route}:${threadId}`);
      return contractRequest(route, {
        params: { id: threadId },
        body: { requestId: request },
        requestId: request,
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["threads"] }),
  });
  const isAnswered = answer.isPending || answer.isSuccess;
  return (
    <section
      aria-labelledby={id}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-primary/50 bg-card p-4"
    >
      <h3 id={id} className="flex items-center gap-2 text-sm font-semibold">
        <FlagIcon aria-hidden className="size-4 shrink-0 text-primary" />
        Everything is finished
      </h3>
      {/* No overscroll-contain: a short summary would keep the swipe from the page. */}
      <div className="max-h-60 min-w-0 overflow-y-auto text-sm">
        <Markdown text={summary} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          className="pointer-coarse:h-11"
          disabled={isAnswered}
          onClick={() => answer.mutate("confirmFeatureComplete")}
        >
          {answer.isPending && answer.variables === "confirmFeatureComplete" ? (
            <Spinner data-icon="inline-start" />
          ) : null}
          Close this session
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="pointer-coarse:h-11"
          disabled={isAnswered}
          onClick={() => answer.mutate("dismissFeatureComplete")}
        >
          Dismiss
        </Button>
        <span className="text-xs text-muted-foreground">Or send a message to go on.</span>
      </div>
      {answer.isError ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage(answer.error)}
        </p>
      ) : null}
    </section>
  );
}
