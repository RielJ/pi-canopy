import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { apiRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import type { PendingApproval } from "@pi-canopy/shared/threads/approval";
import { useMutation } from "@tanstack/react-query";
import { ShieldAlertIcon } from "lucide-react";
import { useId } from "react";

/**
 * POST /threads/:id/approvals. The server answers 202 and the graph drops the card once the call
 * resumes; until then the card keeps its buttons disabled.
 */
function useDecideApproval(threadId: string, taskId: number) {
  return useMutation({
    mutationKey: ["decideApproval", threadId, taskId],
    mutationFn: (approve: boolean) =>
      apiRequest("decideApproval", { params: { id: threadId }, body: { taskId, approve } }),
  });
}

/**
 * One tool call waiting for the user's approval: why it waits, what it would run or write, and
 * Approve or Deny. A denied call tells the agent to go another way.
 */
export function ApprovalCard({
  threadId,
  approval,
}: {
  threadId: string;
  approval: PendingApproval;
}) {
  const labelId = useId();
  const decide = useDecideApproval(threadId, approval.taskId);
  const busy = decide.isPending || decide.isSuccess;
  return (
    <section
      aria-labelledby={labelId}
      data-role="approval"
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-primary/50 bg-muted/40 px-3.5 py-3"
    >
      <p id={labelId} className="flex min-w-0 items-start gap-1.5 text-sm font-medium">
        <ShieldAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 wrap-anywhere">
          Allow <code className="font-mono text-[0.9em]">{approval.tool}</code>? {approval.reason}
        </span>
      </p>
      {approval.detail === undefined ? null : (
        <pre className="ml-5.5 max-h-40 min-w-0 overflow-auto rounded-md bg-background px-2.5 py-1.5 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
          {approval.detail}
        </pre>
      )}
      <div className="flex flex-wrap gap-2 pl-5.5">
        <Button
          type="button"
          size="sm"
          disabled={busy}
          className="h-9 pointer-coarse:h-11"
          onClick={() => decide.mutate(true)}
        >
          {busy && decide.variables === true ? <Spinner data-icon="inline-start" /> : null}
          Approve
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          className="h-9 pointer-coarse:h-11"
          onClick={() => decide.mutate(false)}
        >
          {busy && decide.variables === false ? <Spinner data-icon="inline-start" /> : null}
          Deny
        </Button>
      </div>
      {decide.isError ? (
        <p role="alert" className="pl-5.5 text-xs text-destructive wrap-anywhere">
          {`Couldn't send your answer. ${errorMessage(decide.error)}`}
        </p>
      ) : null}
    </section>
  );
}

/** Every call the thread waits on, oldest first. Renders nothing when none waits. */
export function ApprovalCards({
  threadId,
  approvals,
}: {
  threadId: string;
  approvals: readonly PendingApproval[] | undefined;
}) {
  if (approvals === undefined || approvals.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {approvals.map((approval) => (
        <ApprovalCard key={approval.taskId} threadId={threadId} approval={approval} />
      ))}
    </div>
  );
}
