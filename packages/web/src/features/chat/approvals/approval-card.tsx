import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import type { ApprovalCard as ApprovalCardView } from "@pi-canopy/shared/cards/cards";
import type { ApprovalGrant } from "@pi-canopy/shared/threads/message-requests";
import { projectsKey } from "@/features/settings/queries";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ShieldAlertIcon } from "lucide-react";
import { useId } from "react";

/**
 * One button's answer: deny, approve once, approve with a tree-wide grant, or approve and save the
 * `run` command or the folders it reads to the project's allowlist.
 */
type Decision =
  | { approve: false }
  | { approve: true; grant?: ApprovalGrant }
  | { approve: true; allowAlways: true };

/**
 * POST /threads/:id/approvals. The server answers 202 and the graph drops the card once the call
 * resumes; until then the card keeps its buttons disabled.
 */
function useDecideApproval(threadId: string, cardId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["decideApproval", threadId, cardId],
    mutationFn: (decision: Decision) =>
      contractRequest("decideApproval", {
        params: { id: threadId },
        body: { cardId, ...decision },
      }),
    // What was saved shows in the project's settings, whichever project the thread is in.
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
export const GRANTS: readonly { grant: ApprovalGrant; label: string; title: string }[] = [
  { grant: "15m", label: "Allow 15 min", title: "for the next 15 minutes" },
  { grant: "untilDone", label: "Allow until done", title: "until this tree is done" },
];

/** What "Always allow" saves for the card, or undefined when it cannot be always allowed. */
export function alwaysAllows(card: Pick<ApprovalCardView, "argv" | "readFolders">) {
  if (card.readFolders !== undefined) {
    return `Always allow lets agents in this project read ${card.readFolders.join(", ")} without asking.`;
  }
  return card.argv === undefined
    ? undefined
    : `Always allow lets agents in this project run "${card.argv.join(" ")}" without asking.`;
}

/** A tool call's heading (why it waits) and what it would run or write. */
export function ToolSummary({
  labelId,
  approval,
}: {
  labelId: string;
  approval: ApprovalCardView;
}) {
  return (
    <>
      <p id={labelId} className="flex min-w-0 items-start gap-1.5 text-sm font-medium">
        <ShieldAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 wrap-anywhere">
          Allow <code className="inline-code">{approval.tool}</code>? {approval.reason}
        </span>
      </p>
      {approval.detail === "" ? null : (
        <pre className="ml-5.5 max-h-40 min-w-0 overflow-auto rounded-md bg-background px-2.5 py-1.5 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
          {approval.detail}
        </pre>
      )}
    </>
  );
}

/**
 * One tool call waiting for the user's approval: why it waits, what it would run or write, and
 * Approve or Deny. For `write`, `edit`, `bash` and `run`, two more buttons approve every call of
 * that tool in the tree, for 15 minutes or until the tree is done. A `run` call and a read outside
 * the worktree also offer Always allow, which saves the command or the folder to the project's
 * allowlist. A denied call tells the agent to go another way.
 */
export function ApprovalCard({
  threadId,
  approval,
  onDecided,
}: {
  threadId: string;
  approval: ApprovalCardView;
  /** Runs when the user sends a decision, with whether it approves. */
  onDecided?: (approved: boolean) => void;
}) {
  const labelId = useId();
  const decide = useDecideApproval(threadId, approval.id);
  const send = (decision: Decision) => {
    // Not in `mutate`'s onSuccess: the card can unmount first, and its callbacks then never run.
    onDecided?.(decision.approve);
    decide.mutate(decision);
  };
  const always = alwaysAllows(approval);
  const busy = decide.isPending || decide.isSuccess;
  /** Whether `decision` is the answer in flight, for its button's spinner. */
  const sending = (decision: Decision): boolean =>
    busy && decide.variables !== undefined && buttonOf(decide.variables) === buttonOf(decision);
  return (
    <section
      aria-labelledby={labelId}
      data-role="approval"
      className="flex min-w-0 flex-col gap-2 p-3"
    >
      <ToolSummary labelId={labelId} approval={approval} />
      <div className="flex flex-wrap gap-2 pl-5.5">
        <Button
          type="button"
          size="sm"
          disabled={busy}
          className="h-9 pointer-coarse:h-11"
          onClick={() => send({ approve: true })}
        >
          {sending({ approve: true }) ? <Spinner data-icon="inline-start" /> : null}
          Approve
        </Button>
        {GRANTS.filter(({ grant }) => approval.grants.includes(grant)).map(
          ({ grant, label, title }) => (
            <Button
              key={grant}
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              title={`Approve every ${approval.tool} call in this tree ${title}`}
              className="h-9 pointer-coarse:h-11"
              onClick={() => send({ approve: true, grant })}
            >
              {sending({ approve: true, grant }) ? <Spinner data-icon="inline-start" /> : null}
              {label}
            </Button>
          ),
        )}
        {always === undefined ? null : (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            className="h-9 pointer-coarse:h-11"
            onClick={() => send(ALWAYS)}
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
          onClick={() => send({ approve: false })}
        >
          {sending({ approve: false }) ? <Spinner data-icon="inline-start" /> : null}
          Deny
        </Button>
      </div>
      {always === undefined ? null : (
        <p className="pl-5.5 text-xs text-muted-foreground wrap-anywhere">
          {always} Remove it in Settings.
        </p>
      )}
      {decide.isError ? (
        <p role="alert" className="pl-5.5 text-xs text-destructive wrap-anywhere">
          {`Couldn't send your answer. ${errorMessage(decide.error)}`}
        </p>
      ) : null}
    </section>
  );
}
