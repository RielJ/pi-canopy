import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { apiRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import {
  type ApprovalGrant,
  isGrantableTool,
  type PendingApproval,
} from "@pi-canopy/shared/threads/approval";
import { SPLIT_REQUEST_TOOL_NAME, splitDetailParts } from "@pi-canopy/shared/threads/agent-tools";
import { projectsKey } from "@/features/settings/queries";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { GitForkIcon, ShieldAlertIcon } from "lucide-react";
import { useId } from "react";

/**
 * One button's answer: deny, approve once, approve with a tree-wide grant, or approve and save the
 * `run` command to the project's allowlist.
 */
type Decision =
  | { approve: false }
  | { approve: true; grant?: ApprovalGrant }
  | { approve: true; allowAlways: true };

/**
 * POST /threads/:id/approvals. The server answers 202 and the graph drops the card once the call
 * resumes; until then the card keeps its buttons disabled.
 */
function useDecideApproval(threadId: string, taskId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["decideApproval", threadId, taskId],
    mutationFn: (decision: Decision) =>
      apiRequest("decideApproval", { params: { id: threadId }, body: { taskId, ...decision } }),
    // A saved command shows in the project's settings, whichever project the thread is in.
    onSuccess: (_, decision) =>
      "allowAlways" in decision
        ? queryClient.invalidateQueries({
            predicate: (query) =>
              query.queryKey[0] === projectsKey[0] && query.queryKey[2] === "settings",
          })
        : undefined,
  });
}

/** Which button sent `decision`. */
function buttonOf(decision: Decision): string {
  if (!decision.approve) return "deny";
  if ("allowAlways" in decision) return "always";
  return decision.grant ?? "approve";
}

const ALWAYS: Decision = { approve: true, allowAlways: true };

/** The grant buttons, after Approve. Each also approves the tree's other calls of the tool. */
const GRANTS: readonly { grant: ApprovalGrant; label: string; title: string }[] = [
  { grant: "15m", label: "Allow 15 min", title: "for the next 15 minutes" },
  { grant: "untilDone", label: "Allow until done", title: "until this tree is done" },
];

type SplitParts = ReturnType<typeof splitDetailParts>;

/** The split card's heading and its list of parts, the first one staying in this thread. */
function SplitSummary({ labelId, parts }: { labelId: string; parts: SplitParts }) {
  return (
    <>
      <p id={labelId} className="flex min-w-0 items-start gap-1.5 text-sm font-medium">
        <GitForkIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 wrap-anywhere">
          Split this request into {parts.length} features? Each new one gets its own driver and
          tree.
        </span>
      </p>
      <ol className="ml-5.5 flex min-w-0 list-decimal flex-col gap-0.5 pl-4 text-sm">
        {parts.map((part, index) => (
          <li key={`${index}:${part.title}`} className="wrap-anywhere">
            {part.title}{" "}
            <span className="text-xs text-muted-foreground">
              {part.stays ? "stays in this thread" : "new driver"}
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}

/** A tool call's heading (why it waits) and what it would run or write. */
function ToolSummary({ labelId, approval }: { labelId: string; approval: PendingApproval }) {
  return (
    <>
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
    </>
  );
}

/** The parts of a `split_request` call, or undefined for any other tool. */
function splitPartsOf(approval: PendingApproval): SplitParts | undefined {
  if (approval.tool !== SPLIT_REQUEST_TOOL_NAME || approval.detail === undefined) return undefined;
  return splitDetailParts(approval.detail);
}

/**
 * One tool call waiting for the user's approval: why it waits, what it would run or write, and
 * Approve or Deny. For `write`, `edit`, `bash` and `run`, two more buttons approve every call of
 * that tool in the tree, for 15 minutes or until the tree is done. A `run` call also offers
 * Always allow, which saves its command to the project's allowlist. A denied call tells the agent
 * to go another way. A `split_request` call shows its parts instead, with Split and Keep as one.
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
  const parts = splitPartsOf(approval);
  return (
    <section
      aria-labelledby={labelId}
      data-role="approval"
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-primary/50 bg-muted/40 px-3.5 py-3"
    >
      {parts === undefined ? (
        <ToolSummary labelId={labelId} approval={approval} />
      ) : (
        <SplitSummary labelId={labelId} parts={parts} />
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
          {parts === undefined ? "Approve" : "Split"}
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
        {approval.argv === undefined ? null : (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            title={`Approve, and run "${approval.argv.join(" ")}" in this project without asking from now on. Remove it in Settings.`}
            className="h-9 pointer-coarse:h-11"
            onClick={() => decide.mutate(ALWAYS)}
          >
            {sending(ALWAYS) ? <Spinner data-icon="inline-start" /> : null}
            Always allow
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          className="h-9 pointer-coarse:h-11"
          onClick={() => decide.mutate({ approve: false })}
        >
          {sending({ approve: false }) ? <Spinner data-icon="inline-start" /> : null}
          {parts === undefined ? "Deny" : "Keep as one"}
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
