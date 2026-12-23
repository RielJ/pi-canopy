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
import { Field, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { ForkGroupView } from "@pi-canopy/shared/cards/fork-group";
import { useState } from "react";
import { toast } from "sonner";
import type { BranchRef } from "./actions-context";
import { useCancelFork, useDropBranch } from "./queries";
import { EndingShells } from "@/features/shells/ending-shells";
import { useRequestId } from "@/lib/use-request-id";

type DialogProps = { open: boolean; onOpenChange: (open: boolean) => void };

/**
 * W6 Drop branch. The confirm button is a plain button, not `AlertDialogAction`, so the dialog
 * stays open while the request runs and after a failure (the toast says why).
 */
export function DropDialog({ branch, ...dialog }: DialogProps & { branch: BranchRef }) {
  const drop = useDropBranch();
  const requestId = useRequestId();
  const [reason, setReason] = useState("");

  const confirm = () => {
    const trimmed = reason.trim();
    const body = { threadId: branch.id, ...(trimmed === "" ? {} : { reason: trimmed }) };
    drop.mutate(
      { ...body, requestId: requestId(body) },
      {
        onSuccess: () => {
          dialog.onOpenChange(false);
          toast(`Dropped “${branch.title}”`);
        },
      },
    );
  };

  return (
    <AlertDialog {...dialog}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Drop “{branch.title}”?</AlertDialogTitle>
          <AlertDialogDescription>
            A run in progress stops now. A build worktree is removed; its git branch is kept. The
            branch counts as settled in its fork.
            <EndingShells threadIds={[branch.id]} />
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Field>
          <FieldLabel htmlFor="drop-reason">Reason</FieldLabel>
          <Textarea
            id="drop-reason"
            rows={2}
            placeholder="Optional"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep branch</AlertDialogCancel>
          <Button variant="destructive" disabled={drop.isPending} onClick={confirm}>
            {drop.isPending ? <Spinner data-icon="inline-start" /> : null}
            Drop branch
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** W6 Cancel fork: drops every branch of the group that has not settled. */
export function CancelForkDialog({ group, ...dialog }: DialogProps & { group: ForkGroupView }) {
  const cancel = useCancelFork();
  const requestId = useRequestId();
  const open = group.total - group.settled;

  const confirm = () => {
    cancel.mutate(
      { groupId: group.id, requestId: requestId(group.id) },
      {
        onSuccess: () => {
          dialog.onOpenChange(false);
          toast("Fork cancelled");
        },
      },
    );
  };

  return (
    <AlertDialog {...dialog}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel this fork?</AlertDialogTitle>
          <AlertDialogDescription>
            {open === 0
              ? "No branch is still open. The fork closes."
              : `${open === 1 ? "The 1 open branch is" : `The ${open} open branches are`} dropped and their runs stop. Done branches keep their summaries.`}
            <EndingShells
              threadIds={group.branches
                .filter(({ status }) => status.kind !== "done" && status.kind !== "dropped")
                .map(({ id }) => id)}
            />
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep fork</AlertDialogCancel>
          <Button variant="destructive" disabled={cancel.isPending} onClick={confirm}>
            {cancel.isPending ? <Spinner data-icon="inline-start" /> : null}
            Cancel fork
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
