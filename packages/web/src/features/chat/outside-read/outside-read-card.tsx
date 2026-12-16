import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import type {
  OutsideReadDecision,
  OutsideReadRequestDetails,
} from "@pi-canopy/shared/contract/threads/outside-read";
import { useMutation } from "@tanstack/react-query";
import { FolderCheckIcon, FolderLockIcon, FolderXIcon } from "lucide-react";
import { createContext, use, useId } from "react";

/** The open thread, and each answered request's decision by tool call id. */
export type OutsideReadState = {
  readonly threadId: string;
  readonly decisions: ReadonlyMap<string, OutsideReadDecision>;
};

export const OutsideReadContext = createContext<OutsideReadState | undefined>(undefined);

/**
 * POST /threads/:id/outside-reads. The tool call id is the `requestId`, so a second click or a
 * retry of the same card is a no-op on the server.
 */
function useDecideOutsideRead({
  threadId,
  callId,
  dir,
}: {
  threadId: string;
  callId: string;
  dir: string;
}) {
  return useMutation({
    mutationKey: ["decideOutsideRead", threadId, callId],
    mutationFn: (decision: OutsideReadDecision) =>
      contractRequest("decideOutsideRead", {
        params: { id: threadId },
        body: { dir, decision },
        requestId: callId,
      }),
  });
}

/** A path on its own line: mono, and free to break anywhere so it never scrolls sideways. */
function PathText({ children }: { children: string }) {
  return <code className="inline-code wrap-anywhere">{children}</code>;
}

function DecidedLine({ decision, dir }: { decision: OutsideReadDecision; dir: string }) {
  const Icon = decision === "allow" ? FolderCheckIcon : FolderXIcon;
  return (
    <p
      data-role="outside-read"
      data-decision={decision}
      className="flex min-w-0 items-start gap-1.5 text-sm text-muted-foreground"
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0">
        {decision === "allow" ? "Allowed" : "Denied"} reading <PathText>{dir}</PathText>
      </span>
    </p>
  );
}

/**
 * A read tool's request to read a folder outside the repo: Allow for this thread or Deny. Once
 * answered (the decision message is in the transcript, or the server took the click) it is one
 * line with the outcome.
 */
export function OutsideReadCard({
  callId,
  request,
}: {
  callId: string;
  request: OutsideReadRequestDetails;
}) {
  const state = use(OutsideReadContext);
  const labelId = useId();
  const decide = useDecideOutsideRead({
    threadId: state?.threadId ?? "",
    callId,
    dir: request.dir,
  });
  const decided = state?.decisions.get(callId) ?? (decide.isSuccess ? decide.variables : undefined);
  if (decided !== undefined) return <DecidedLine decision={decided} dir={request.dir} />;

  const busy = decide.isPending || state === undefined;
  return (
    <section
      aria-labelledby={labelId}
      data-role="outside-read"
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-primary/50 bg-muted/40 px-3.5 py-3"
    >
      <p id={labelId} className="flex min-w-0 items-start gap-1.5 text-sm font-medium">
        <FolderLockIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0">
          Allow reading <PathText>{request.dir}</PathText>?
        </span>
      </p>
      <p className="min-w-0 pl-5.5 text-xs text-muted-foreground">
        <span className="sr-only">Asked for </span>
        <PathText>{request.path}</PathText>
      </p>
      <div className="flex flex-wrap gap-2 pl-5.5">
        <Button
          type="button"
          size="sm"
          disabled={busy}
          className="h-9 pointer-coarse:h-11"
          onClick={() => decide.mutate("allow")}
        >
          {decide.isPending && decide.variables === "allow" ? (
            <Spinner data-icon="inline-start" />
          ) : null}
          Allow for this thread
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          className="h-9 pointer-coarse:h-11"
          onClick={() => decide.mutate("deny")}
        >
          {decide.isPending && decide.variables === "deny" ? (
            <Spinner data-icon="inline-start" />
          ) : null}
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
