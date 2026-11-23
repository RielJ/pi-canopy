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
import { Spinner } from "@/components/ui/spinner";

/** The message the composer sends for **Start** (W5.1); the brief is already in the agent's context. */
export const START_MESSAGE = "Start.";

/**
 * W5.2 "Start anyway?": the server refused a send to a draft branch because a dependency is not
 * Done. `reason` is the server's message ("1 dependency isn't Done"). Confirm is a plain button,
 * so the dialog stays open while the resend runs. The dialog has no trigger for focus to return
 * to, so on close focus goes to `returnFocus` (the composer), not `<body>`.
 */
export function StartAnywayDialog({
  reason,
  pending,
  onConfirm,
  onCancel,
  returnFocus,
}: {
  /** The refusal to confirm, or undefined while there is none (the dialog is closed). */
  reason: string | undefined;
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  returnFocus: () => void;
}) {
  return (
    <AlertDialog open={reason !== undefined} onOpenChange={(open) => (open ? null : onCancel())}>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Start anyway?</AlertDialogTitle>
          <AlertDialogDescription>
            {`${reason ?? ""}. This branch may build on work that isn't finished yet.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button disabled={pending} onClick={onConfirm}>
            {pending ? <Spinner data-icon="inline-start" /> : null}
            Start anyway
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
