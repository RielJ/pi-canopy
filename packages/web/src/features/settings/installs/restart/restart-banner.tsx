import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import { useState } from "react";
import { useProjectExtensions } from "../../queries";
import { useRestartServer, useRestartStatus } from "./restart-queries";
import { useRestartNeeded } from "./restart-store";

/**
 * W7.1: "Restart to load new tools", when an install, update or uninstall said so, or an
 * extension row's tools wait for a restart. Nothing renders otherwise.
 */
export function RestartBanner({ projectId }: { projectId: string }) {
  const noted = useRestartNeeded((state) => state.needed);
  const extensions = useProjectExtensions(projectId);
  const [open, setOpen] = useState(false);
  const rowNeedsRestart =
    extensions.data?.extensions.some((extension) => extension.toolsNeedRestart === true) ?? false;
  if (!noted && !rowNeedsRestart && !open) return null;
  return (
    <>
      <Alert className="mt-2 mb-4">
        <AlertTitle>Restart to load new tools</AlertTitle>
        <AlertDescription>
          The server loads extension tools when it starts. Running threads pause and resume.
        </AlertDescription>
        <AlertAction>
          <Button type="button" size="sm" className="h-11 md:h-7" onClick={() => setOpen(true)}>
            Restart
          </Button>
        </AlertAction>
      </Alert>
      <AlertDialog open={open} onOpenChange={setOpen}>
        {open ? <RestartDialogBody onDone={() => setOpen(false)} /> : null}
      </AlertDialog>
    </>
  );
}

function runsLine(count: number) {
  if (count === 0) return "No runs are in progress.";
  return count === 1
    ? "1 run will pause and resume after the restart."
    : `${count} runs will pause and resume after the restart.`;
}

function RestartDialogBody({ onDone }: { onDone: () => void }) {
  const status = useRestartStatus();
  const restart = useRestartServer();
  const requestId = useRequestId();
  const supervised = status.data?.supervised;
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Restart the server?</AlertDialogTitle>
        <AlertDialogDescription>
          {restart.isPending
            ? "Restarting… This page reconnects when the server is back."
            : status.data === undefined
              ? "Checking for runs in progress."
              : supervised === false
                ? "This server was not started by a just recipe, so it cannot start itself again. Stop it and start it again in its terminal."
                : runsLine(status.data.runningThreads.length)}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {status.data === undefined ? (
        status.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage(status.error)}
          </p>
        ) : (
          <div aria-busy="true" aria-label="Loading runs" className="flex flex-col gap-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        )
      ) : status.data.runningThreads.length > 0 ? (
        <ul
          aria-label="Running threads"
          className="flex flex-col divide-y rounded-md border text-sm"
        >
          {status.data.runningThreads.map((thread) => (
            <li key={thread.id} className="min-w-0 truncate px-3 py-2">
              {thread.title || "Untitled thread"}
            </li>
          ))}
        </ul>
      ) : null}
      {restart.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(restart.error)}
        </p>
      ) : null}
      <AlertDialogFooter>
        <AlertDialogCancel className="h-11 md:h-9" disabled={restart.isPending}>
          {supervised === false ? "Close" : "Cancel"}
        </AlertDialogCancel>
        {supervised === false ? null : (
          <Button
            type="button"
            className="h-11 md:h-9"
            disabled={status.data === undefined || restart.isPending}
            onClick={() => restart.mutate(requestId("restart"), { onSuccess: onDone })}
          >
            {restart.isPending ? <Spinner data-icon="inline-start" /> : null}
            {restart.isPending ? "Restarting…" : "Restart"}
          </Button>
        )}
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}
