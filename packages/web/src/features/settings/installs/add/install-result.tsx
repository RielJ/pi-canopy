import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { InstallResponse } from "@pi-canopy/shared/installs/install";
import { CircleCheckIcon, CircleXIcon, RotateCwIcon } from "lucide-react";

/** The install request is running; it cannot be cancelled (the server rolls back on failure). */
export function InstallingStep({ source }: { source: string }) {
  return (
    <p role="status" className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
      <Spinner />
      <span className="min-w-0 break-all">Installing {source}…</span>
    </p>
  );
}

/** W1.6, W3.6: what was installed and where. */
export function DoneStep({ result, onClose }: { result: InstallResponse; onClose: () => void }) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Alert>
        <CircleCheckIcon />
        <AlertTitle>
          {result.installed.length === 1
            ? "Installed"
            : `Installed ${result.installed.length} items`}
        </AlertTitle>
        <AlertDescription>
          <ul className="flex min-w-0 flex-col gap-2">
            {result.installed.map((item) => (
              <li key={`${item.kind}:${item.name}`} className="flex min-w-0 flex-col">
                <span className="font-medium break-all text-foreground">{item.name}</span>
                <span className="font-mono text-xs break-all">{item.path}</span>
              </li>
            ))}
          </ul>
        </AlertDescription>
      </Alert>
      {result.toolsNeedRestart ? (
        <p className="text-sm text-muted-foreground">
          Its tools load after the server restarts. Skills work in new threads now.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">New threads can use it now.</p>
      )}
      <div className="flex justify-end">
        <Button type="button" onClick={onClose}>
          Done
        </Button>
      </div>
    </div>
  );
}

/**
 * FR-30, FR-31: the install failed and was rolled back. Shows the server's last output lines and
 * Retry, which stages the source again (→ previewing).
 */
export function FailedStep({
  message,
  outputTail,
  onRetry,
  onClose,
}: {
  message: string;
  outputTail: readonly string[];
  onRetry: () => void;
  onClose: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Alert variant="destructive">
        <CircleXIcon />
        <AlertTitle>Install failed</AlertTitle>
        <AlertDescription className="break-words">{message}</AlertDescription>
      </Alert>
      {outputTail.length > 0 ? (
        <section aria-label="Install output" className="flex min-w-0 flex-col gap-2">
          <h3 className="text-sm font-medium">Last output</h3>
          <pre
            // A scrollable region must take focus, so a keyboard user can scroll it.
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            className="max-h-64 overflow-auto overscroll-contain rounded-md bg-muted p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-all"
          >
            {outputTail.join("\n")}
          </pre>
        </section>
      ) : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={onClose}>
          Close
        </Button>
        <Button type="button" onClick={onRetry}>
          <RotateCwIcon data-icon="inline-start" />
          Retry
        </Button>
      </div>
    </div>
  );
}
