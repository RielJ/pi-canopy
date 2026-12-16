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
import { useRequestId } from "@/lib/use-request-id";
import type { InstallRef, InstallTarget } from "@pi-canopy/shared/contract/installs/install";
import { useState } from "react";
import { InstallError } from "./install-error";
import { refLabel } from "./install-ref";
import { useUninstall } from "./manage-queries";

/**
 * Uninstall on a canopy-installed row, with a confirmation dialog (W6, FR-27, FR-28). The row
 * button is outline with red text, so a list of installs is not a column of red buttons; the
 * dialog's confirm button keeps the destructive fill.
 */
export function UninstallButton({ item, target }: { item: InstallRef; target: InstallTarget }) {
  const [open, setOpen] = useState(false);
  const label = refLabel(item);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-11 text-destructive hover:text-destructive aria-expanded:text-destructive md:h-7"
        aria-label={`Uninstall ${label}`}
        onClick={() => setOpen(true)}
      >
        Uninstall
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        {open ? (
          <UninstallDialogBody item={item} target={target} onDone={() => setOpen(false)} />
        ) : null}
      </AlertDialog>
    </>
  );
}

function UninstallDialogBody({
  item,
  target,
  onDone,
}: {
  item: InstallRef;
  target: InstallTarget;
  onDone: () => void;
}) {
  const uninstall = useUninstall();
  const requestId = useRequestId();
  const where = target.scope === "global" ? "every project (~/.pi/agent)" : "this project";
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle className="break-all">Uninstall {refLabel(item)}?</AlertDialogTitle>
        <AlertDialogDescription className="text-pretty">
          {item.kind === "skill"
            ? `Deletes the skill's folder and its switch from ${where}.`
            : `Switches it off, removes it from pi's settings for ${where} and deletes its files. Runs in progress finish first.`}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <InstallError error={uninstall.error} />
      <AlertDialogFooter>
        <AlertDialogCancel className="h-11 md:h-9" disabled={uninstall.isPending}>
          Cancel
        </AlertDialogCancel>
        <Button
          type="button"
          variant="destructive"
          className="h-11 md:h-9"
          disabled={uninstall.isPending}
          onClick={() =>
            uninstall.mutate(
              { ref: item, target, requestId: requestId({ item, target }) },
              { onSuccess: onDone },
            )
          }
        >
          {uninstall.isPending ? <Spinner /> : null}
          Uninstall
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}
