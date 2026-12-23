import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useGraphNode, useGraphSubscription } from "@/features/sync/sync-provider";
import { useState } from "react";
import { ActionButton } from "./action-button";

/** Grafts a feature root, and asks first when its changes are not approved (pi-kit RS-4). */
export function GraftButton({
  rootId,
  label,
  busy,
  disabled,
  onGraft,
}: {
  rootId: string;
  label: string;
  busy: boolean;
  disabled: boolean;
  onGraft: () => void;
}) {
  const [isAsking, setIsAsking] = useState(false);
  const isApproved = useGraphNode(useGraphSubscription(rootId), rootId)?.reviewState === "approved";
  return (
    <>
      <ActionButton
        label={label}
        busy={busy}
        disabled={disabled}
        onClick={() => (isApproved ? onGraft() : setIsAsking(true))}
      />
      <AlertDialog open={isAsking} onOpenChange={setIsAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>The changes are not approved. Graft anyway?</AlertDialogTitle>
            <AlertDialogDescription>
              To review them first, open Changes on the HEAD.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={onGraft}>Graft anyway</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
