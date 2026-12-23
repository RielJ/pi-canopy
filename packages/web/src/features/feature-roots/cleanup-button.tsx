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
import { EndingShells, useEndingShells } from "@/features/shells/ending-shells";
import { useState } from "react";
import { ActionButton } from "./action-button";

/** Cleans up a merged feature, and asks first when that ends a shell (sessions spec SH-9). */
export function CleanupButton({
  rootId,
  busy,
  disabled,
  onCleanup,
}: {
  rootId: string;
  busy: boolean;
  disabled: boolean;
  onCleanup: () => void;
}) {
  const [isAsking, setIsAsking] = useState(false);
  const endsShells = useEndingShells([rootId]).length > 0;
  return (
    <>
      <ActionButton
        label="Clean up"
        busy={busy}
        disabled={disabled}
        onClick={() => (endsShells ? setIsAsking(true) : onCleanup())}
      />
      <AlertDialog open={isAsking} onOpenChange={setIsAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clean up this feature?</AlertDialogTitle>
            <AlertDialogDescription>
              Its worktrees and merged branches are removed.
              <EndingShells threadIds={[rootId]} />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={onCleanup}>Clean up</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
