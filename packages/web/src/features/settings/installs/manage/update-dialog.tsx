import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useRequestId } from "@/lib/use-request-id";
import type { AvailableUpdate, InstallTarget } from "@pi-canopy/shared/contract/installs/install";
import { useId, useState } from "react";
import { InstallError } from "./install-error";
import { refLabel } from "./install-ref";
import { useApplyUpdate, useUpdatePreview } from "./manage-queries";
import { UnifiedDiff } from "./unified-diff";

/** Short form of a commit or version for the button and title. */
function shortRevision(revision: string) {
  return /^[0-9a-f]{12,}$/.test(revision) ? revision.slice(0, 7) : revision;
}

/** Update on a row that Check for updates found newer (W5, FR-26). */
export function UpdateButton({
  update,
  target,
}: {
  update: AvailableUpdate;
  target: InstallTarget;
}) {
  const [open, setOpen] = useState(false);
  const label = refLabel(update.ref);
  return (
    <>
      <Button
        type="button"
        size="sm"
        className="h-11 md:h-7"
        aria-label={`Update ${label} to ${shortRevision(update.latest)}`}
        onClick={() => setOpen(true)}
      >
        Update to {shortRevision(update.latest)}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {open ? (
          <UpdateDialogBody update={update} target={target} onDone={() => setOpen(false)} />
        ) : null}
      </Dialog>
    </>
  );
}

function UpdateDialogBody({
  update,
  target,
  onDone,
}: {
  update: AvailableUpdate;
  target: InstallTarget;
  onDone: () => void;
}) {
  const preview = useUpdatePreview(update.ref, target);
  const apply = useApplyUpdate();
  const requestId = useRequestId();
  const [scriptsAllowed, setScriptsAllowed] = useState(false);
  const [globalConfirmed, setGlobalConfirmed] = useState(false);
  const ids = { scripts: useId(), global: useId() };
  const isGlobal = target.scope === "global";
  const isPackage = update.ref.kind === "package";
  const from = shortRevision(preview.data?.from ?? update.current);
  const to = shortRevision(preview.data?.to ?? update.latest);
  const canApply = preview.data !== undefined && !apply.isPending && (!isGlobal || globalConfirmed);

  function confirm() {
    if (preview.data === undefined) return;
    const values = { previewId: preview.data.previewId, scriptsAllowed, globalConfirmed };
    apply.mutate({ ...values, requestId: requestId(values) }, { onSuccess: onDone });
  }

  return (
    <DialogContent className="flex max-h-[90dvh] flex-col sm:max-w-2xl">
      <DialogHeader className="pr-8">
        <DialogTitle className="break-all">Update {refLabel(update.ref)}</DialogTitle>
        <DialogDescription>
          <span className="font-mono">{from}</span> → <span className="font-mono">{to}</span>
          {isPackage
            ? ". Below: changes to the manifest, dependencies and install scripts."
            : ". Below: changes to SKILL.md."}{" "}
          Its switch stays as it is.
        </DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">
        {preview.data !== undefined ? (
          <UnifiedDiff diff={preview.data.diff} />
        ) : preview.isError ? (
          <InstallError error={preview.error} />
        ) : (
          <div aria-busy="true" aria-label="Loading the changes" className="flex flex-col gap-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        )}
        {isPackage ? (
          <Field orientation="horizontal">
            <Checkbox
              id={ids.scripts}
              checked={scriptsAllowed}
              onCheckedChange={(checked) => setScriptsAllowed(checked === true)}
            />
            <FieldContent>
              <FieldLabel htmlFor={ids.scripts} className="font-normal">
                Run install scripts
              </FieldLabel>
              {scriptsAllowed ? (
                <FieldDescription className="text-destructive">
                  Install scripts run any code the package ships, on this machine.
                </FieldDescription>
              ) : null}
            </FieldContent>
          </Field>
        ) : null}
        {isGlobal ? (
          <Field orientation="horizontal">
            <Checkbox
              id={ids.global}
              checked={globalConfirmed}
              onCheckedChange={(checked) => setGlobalConfirmed(checked === true)}
            />
            <FieldContent>
              <FieldLabel htmlFor={ids.global} className="font-normal">
                Update it for every project
              </FieldLabel>
              <FieldDescription>
                Writes to ~/.pi/agent. Your pi CLI sessions and every pi-canopy project load it
                {isPackage ? " and run its code" : ""}.
              </FieldDescription>
            </FieldContent>
          </Field>
        ) : null}
        <InstallError error={apply.error} />
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline" className="h-11 md:h-9">
            Cancel
          </Button>
        </DialogClose>
        <Button type="button" className="h-11 md:h-9" disabled={!canApply} onClick={confirm}>
          {apply.isPending ? <Spinner /> : null}
          Update
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
