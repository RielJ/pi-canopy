import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { contractRequest } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RotateCwIcon } from "lucide-react";
import { toast } from "sonner";

/**
 * POST /threads/:id/retry: continues a failed model turn. The new run arrives over the socket;
 * the thread list is refetched for the status.
 */
export function useRetryTurn(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => contractRequest("retry", { params: { id: threadId }, body: {} }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["threads"] }),
    onError: (error) => toast.error(`Couldn't retry: ${error.message}`),
  });
}

/**
 * Retry for a failed thread's last turn, in the chat (on the failed turn) and on Next's Failed
 * rows. `label` names the thread where several Retry buttons share a page.
 */
export function RetryTurnButton({
  threadId,
  label,
  className,
}: {
  threadId: string;
  label?: string;
  className?: string;
}) {
  const retry = useRetryTurn(threadId);
  return (
    <Button
      type="button"
      variant="destructive"
      size="sm"
      aria-label={label}
      disabled={retry.isPending}
      className={cn("h-9 pointer-coarse:h-11", className)}
      onClick={() => retry.mutate()}
    >
      {retry.isPending ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <RotateCwIcon data-icon="inline-start" />
      )}
      Retry
    </Button>
  );
}
