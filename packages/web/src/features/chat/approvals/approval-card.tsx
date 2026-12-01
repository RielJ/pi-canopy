import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { apiRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import {
  type ApprovalGrant,
  isGrantableTool,
  type PendingApproval,
} from "@pi-canopy/shared/threads/approval";
import { useMutation } from "@tanstack/react-query";
import { ShieldAlertIcon } from "lucide-react";
import { useId } from "react";

/** One button's answer: deny, approve once, or approve with a tree-wide grant. */
type Decision = { approve: false } | { approve: true; grant?: ApprovalGrant };

/**
 * POST /threads/:id/approvals. The server answers 202 and the graph drops the card once the call
 * resumes; until then the card keeps its buttons disabled.
 */
function useDecideApproval(threadId: string, taskId: number) {
  return useMutation({
    mutationKey: ["decideApproval", threadId, taskId],
    mutationFn: (decision: Decision) =>
      apiRequest("decideApproval", { params: { id: threadId }, body: { taskId, ...decision } }),
  });
}

/** Which button sent `decision`. */
function buttonOf(decision: Decision): string {
  return decision.approve ? (decision.grant ?? "approve") : "deny";
}

/** The grant buttons, after Approve. Each also approves the tree's other calls of the tool. */
const GRANTS: readonly { grant: ApprovalGrant; label: string; title: string }[] = [
  { grant: "15m", label: "Allow 15 min", title: "for the next 15 minutes" },
  { grant: "untilDone", label: "Allow until done", title: "until this tree is done" },
];

/**
 * One tool call waiting for the user's approval: why it waits, what it would run or write, and
 * Approve or Deny. For `write`, `edit`, `bash` and `run`, two more buttons approve every call of
 * that tool in the tree, for 15 minutes or until the tree is done. A denied call tells the agent
 * to go another way.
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
  /** Whether `decision` is the answer in flight, for its button's spinner. */
  const sending = (decision: Decision): boolean =>
    busy && decide.variables !== undefined && buttonOf(decide.variables) === buttonOf(decision);
  return (
    <section
      aria-labelledby={labelId}
      data-role="approval"
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-primary/50 bg-muted/40 px-3.5 py-3"
    >
      <p id={labelId} className="flex min-w-0 items-start gap-1.5 text-sm font-medium">
        <ShieldAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 wrap-anywhere">
          Allow <code className="inline-code">{approval.tool}</code>? {approval.reason}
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
          onClick={() => decide.mutate({ approve: true })}
        >
          {sending({ approve: true }) ? <Spinner data-icon="inline-start" /> : null}
          Approve
        </Button>
        {isGrantableTool(approval.tool)
          ? GRANTS.map(({ grant, label, title }) => (
              <Button
                key={grant}
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy}
                title={`Approve every ${approval.tool} call in this tree ${title}`}
                className="h-9 pointer-coarse:h-11"
                onClick={() => decide.mutate({ approve: true, grant })}
              >
                {sending({ approve: true, grant }) ? <Spinner data-icon="inline-start" /> : null}
                {label}
              </Button>
            ))
          : null}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          className="h-9 pointer-coarse:h-11"
          onClick={() => decide.mutate({ approve: false })}
        >
          {sending({ approve: false }) ? <Spinner data-icon="inline-start" /> : null}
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
