import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { EndingShells } from "@/features/shells/ending-shells";
import { errorMessage, treeBusyLiveThreads, type ApiLiveThreads } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import { MAX_CLOSE_REASON_LENGTH } from "@pi-canopy/shared/tree/tree-requests";
import { CloseOutcomeSchema, type CloseOutcome } from "@pi-canopy/shared/threads/thread-fields";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { toast } from "sonner";
import { closeTreeSummary, OUTCOME_LABEL, type TreeTarget } from "./close-tree";
import { useCloseTree } from "./queries";

const OUTCOME_HINT = {
  done: "Already implemented",
  abandoned: "Not viable or not good enough",
} as const satisfies Record<CloseOutcome, string>;

const LIVE_REASON_LABEL = {
  running: "Running",
  queued: "Queued",
  merge_conflict: "Merge conflict",
  driver_awake: "Driver awake",
  background_run: "Background run",
} as const satisfies Record<ApiLiveThreads[number]["reason"], string>;

function isCloseOutcome(value: string): value is CloseOutcome {
  return CloseOutcomeSchema.options.some((outcome) => outcome === value);
}

/**
 * Close feature… / Close chat tree… (`POST /threads/:id/close-tree`): pick Done or Abandoned, add
 * an optional reason. The tree is archived and frozen, its worktrees removed (uncommitted work
 * saved as a WIP commit, branches kept). A 409 `tree_busy` lists the running threads with links and
 * keeps the dialog open; success toasts what was saved and opens the project's Chats.
 */
export function CloseTreeDialog({
  target,
  open,
  onOpenChange,
}: {
  target: TreeTarget;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const close = useCloseTree();
  const requestId = useRequestId();
  const navigate = useNavigate();
  const [outcome, setOutcome] = useState<CloseOutcome | undefined>(undefined);
  const [reason, setReason] = useState("");
  const id = useId();
  const feature = target.kind === "feature";
  const noun = feature ? "feature" : "chat tree";
  const live = close.isError ? treeBusyLiveThreads(close.error) : null;
  const failure = close.isError && live === null ? errorMessage(close.error) : null;
  // Only background runs block: Close can go ahead and stop them. A running thread must be stopped.
  const forceable =
    live !== null && live.length > 0 && live.every((t) => t.reason === "background_run");

  const confirm = (force: boolean) => {
    if (outcome === undefined) return;
    const trimmed = reason.trim();
    const body = {
      outcome,
      ...(trimmed === "" ? {} : { reason: trimmed }),
      ...(force ? { force } : {}),
    };
    close.mutate(
      { threadId: target.threadId, ...body, requestId: requestId(body) },
      {
        onSuccess: (result) => {
          onOpenChange(false);
          toast.success(`Closed “${target.title}” as ${OUTCOME_LABEL[outcome]}`, {
            description: closeTreeSummary(result),
          });
          void navigate({ from: "/p/$projectId", to: "/p/$projectId/terminal" });
        },
      },
    );
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-pretty wrap-anywhere">
            Close “{target.title}”?
          </AlertDialogTitle>
          <AlertDialogDescription className="text-pretty">
            Its worktrees are removed: uncommitted work is saved as a WIP commit and every branch is
            kept. The {noun} leaves Chats, Next and the tracker, and nothing in it runs until you
            reopen it.
            <EndingShells threadIds={[target.threadId]} />
          </AlertDialogDescription>
        </AlertDialogHeader>
        <FieldSet>
          <FieldLegend variant="label">Outcome</FieldLegend>
          <RadioGroup
            value={outcome ?? ""}
            onValueChange={(value) => {
              if (isCloseOutcome(value)) setOutcome(value);
            }}
          >
            {CloseOutcomeSchema.options.map((value) => (
              <FieldLabel key={value} htmlFor={`${id}-${value}`}>
                <Field orientation="horizontal">
                  <RadioGroupItem value={value} id={`${id}-${value}`} />
                  <FieldContent>
                    <FieldTitle>{OUTCOME_LABEL[value]}</FieldTitle>
                    <FieldDescription>{OUTCOME_HINT[value]}</FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
            ))}
          </RadioGroup>
        </FieldSet>
        <Field>
          <FieldLabel htmlFor={`${id}-reason`}>Reason</FieldLabel>
          <Textarea
            id={`${id}-reason`}
            rows={2}
            maxLength={MAX_CLOSE_REASON_LENGTH}
            placeholder="Optional"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        {live === null ? null : (
          <LiveThreads
            threads={live}
            noun={noun}
            forceable={forceable}
            onOpen={() => onOpenChange(false)}
          />
        )}
        {failure === null ? null : (
          <p role="alert" className="text-sm text-pretty text-destructive">
            {failure}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Keep open</AlertDialogCancel>
          {forceable ? (
            <Button
              variant="destructive"
              disabled={outcome === undefined || close.isPending}
              onClick={() => confirm(true)}
            >
              {close.isPending ? <Spinner data-icon="inline-start" /> : null}
              Stop runs and close
            </Button>
          ) : (
            <Button
              disabled={outcome === undefined || close.isPending}
              onClick={() => confirm(false)}
            >
              {close.isPending ? <Spinner data-icon="inline-start" /> : null}
              {feature ? "Close feature" : "Close chat tree"}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A 409 `tree_busy`'s threads: each opens its chat, where the user can stop it. */
function LiveThreads({
  threads,
  noun,
  forceable,
  onOpen,
}: {
  threads: ApiLiveThreads;
  noun: string;
  forceable: boolean;
  onOpen: () => void;
}) {
  return (
    <div role="alert" className="flex flex-col gap-2 text-sm">
      {forceable ? (
        <p className="text-pretty">
          {threads.length === 1 ? "1 node has" : `${threads.length} nodes have`} plans, reviews or
          subagents still running in this {noun}. Closing stops them and their results are lost.
        </p>
      ) : (
        <p className="text-pretty">
          {threads.length === 1 ? "1 thread is" : `${threads.length} threads are`} still working in
          this {noun}. Stop {threads.length === 1 ? "it" : "them"} first, then close.
        </p>
      )}
      <ul aria-label="Running threads" className="flex flex-col divide-y rounded-lg border">
        {threads.map((thread) => (
          <li key={thread.id} className="flex items-center justify-between gap-3 px-3 py-2">
            <Link
              from="/p/$projectId"
              to="/p/$projectId/r/$rootId/t/$threadId"
              params={{ rootId: thread.rootId, threadId: thread.id }}
              className="min-w-0 truncate font-medium underline-offset-3 hover:underline pointer-coarse:py-1.5"
              title={thread.title || undefined}
              onClick={onOpen}
            >
              {thread.title || "Untitled thread"}
            </Link>
            <span className="shrink-0 text-xs text-muted-foreground">
              {LIVE_REASON_LABEL[thread.reason]}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
