/** The session says that everything it started is finished: the user confirms, which closes it. */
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
  const confirm = useMutation({
    mutationFn: (request: string) =>
      contractRequest("confirmFeatureComplete", {
        params: { id: threadId },
        body: { requestId: request },
        requestId: request,
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["threads"] }),
  });
  return (
    <section
      aria-labelledby={id}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-primary/50 bg-card p-4"
    >
      <h3 id={id} className="flex items-center gap-2 text-sm font-semibold">
        <FlagIcon aria-hidden className="size-4 shrink-0 text-primary" />
        Everything is finished
      </h3>
      <div className="max-h-60 min-w-0 overflow-y-auto overscroll-contain text-sm">
        <Markdown text={summary} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          className="pointer-coarse:h-11"
          disabled={confirm.isPending || confirm.isSuccess}
          onClick={() => confirm.mutate(requestId(threadId))}
        >
          {confirm.isPending ? <Spinner data-icon="inline-start" /> : null}
          Close this session
        </Button>
        <span className="text-xs text-muted-foreground">Or send a message to go on.</span>
      </div>
      {confirm.isError ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage(confirm.error)}
        </p>
      ) : null}
    </section>
  );
}
