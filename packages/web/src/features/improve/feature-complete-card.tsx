import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { apiRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import { cn } from "@/lib/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FlagIcon } from "lucide-react";
import { toast } from "sonner";

/**
 * `POST /threads/:id/feature-complete` (FR-I11). The server marks the driver Done and clears its
 * `pendingCompletion`, so the thread lists refetch to show it.
 */
export function useConfirmFeatureComplete(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (requestId: string) =>
      apiRequest("confirmFeatureComplete", {
        params: { id: threadId },
        body: { requestId },
        requestId,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["threads"] }),
    onError: (error) =>
      toast.error("Couldn't confirm the feature", { description: errorMessage(error) }),
  });
}

/**
 * The driver's `propose_complete` waiting for the user (FR-I11): its summary and **Confirm
 * feature complete**. Shown on the Improve row and in the driver's chat. One click sends one
 * request; a retry after a failure reuses its `requestId`.
 */
export function FeatureCompleteCard({
  threadId,
  summary,
  className,
}: {
  threadId: string;
  summary: string;
  className?: string;
}) {
  const confirm = useConfirmFeatureComplete(threadId);
  const requestId = useRequestId();
  return (
    <Alert className={cn("relative z-10", className)}>
      <FlagIcon aria-hidden />
      <AlertTitle>Feature ready to confirm</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3">
        <p className="line-clamp-6 whitespace-pre-wrap break-words text-pretty">{summary}</p>
        <Button
          type="button"
          size="sm"
          disabled={confirm.isPending}
          onClick={() => confirm.mutate(requestId(threadId))}
        >
          {confirm.isPending ? <Spinner data-icon="inline-start" /> : null}
          Confirm feature complete
        </Button>
      </AlertDescription>
    </Alert>
  );
}
