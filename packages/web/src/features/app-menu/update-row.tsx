import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { MenuRow, MenuRowText } from "@/features/projects/project-switcher-row";
import type { UpdateStatus } from "@pi-canopy/shared/contract/devices/server-update";
import { ArrowUpCircleIcon, ChevronDownIcon, RotateCwIcon, TriangleAlertIcon } from "lucide-react";
import { behindText, elapsedText, shortSha } from "./update-labels";

export interface UpdateRowProps {
  /** `GET /server/update`; undefined until it answers. */
  status: UpdateStatus | undefined;
  /** When `status` was fetched (ms): the clock for the building row's elapsed time. */
  now: number;
  /** `POST /server/update` is in the air. */
  starting: boolean;
  /** Why the last `POST /server/update` failed, if it did. */
  startError: string | undefined;
  onUpdate: () => void;
  onReload: () => void;
}

/** A row that reports progress and takes no tap. */
function ProgressRow({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div
      aria-live="polite"
      className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2.5 py-2 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
    >
      <Spinner />
      <MenuRowText title={title} subtitle={subtitle} />
    </div>
  );
}

function StartError({ message }: { message: string | undefined }) {
  if (message === undefined) return null;
  return (
    <p role="alert" className="px-2.5 text-xs text-destructive">
      {message}
    </p>
  );
}

/**
 * The ⋯ menu's update row, under the status card. Outside a supervised production release it is a
 * plain Reload. Otherwise it offers the repo's local `main`, then follows the build and the
 * restart; the menu reloads the tab once the new release answers.
 */
export function UpdateRow({
  status,
  now,
  starting,
  startError,
  onUpdate,
  onReload,
}: UpdateRowProps) {
  if (status === undefined || !status.available) {
    return (
      <MenuRow onClick={onReload}>
        <RotateCwIcon aria-hidden />
        <MenuRowText title="Reload" subtitle="Load this page again" />
      </MenuRow>
    );
  }
  switch (status.state) {
    case "building":
      return (
        <ProgressRow
          title={`Building ${shortSha(status.target)}…`}
          subtitle={elapsedText(now - Date.parse(status.startedAt))}
        />
      );
    case "restarting":
      return <ProgressRow title="Restarting…" subtitle="Waits for running tool calls" />;
    case "failed":
      return (
        <div className="flex flex-col gap-1">
          <Collapsible className="flex flex-col gap-1">
            <CollapsibleTrigger asChild>
              <MenuRow className="group">
                <TriangleAlertIcon aria-hidden className="text-destructive!" />
                <MenuRowText title="Update failed" subtitle="Show the build log" />
                <ChevronDownIcon
                  aria-hidden
                  className="transition-transform group-data-[state=open]:rotate-180"
                />
              </MenuRow>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <pre
                aria-label="Build log"
                className="max-h-48 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono text-xs whitespace-pre-wrap"
              >
                {status.error}
              </pre>
            </CollapsibleContent>
          </Collapsible>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mx-2.5 h-11 md:h-8"
            disabled={starting}
            onClick={onUpdate}
          >
            {starting ? <Spinner data-icon="inline-start" /> : null}
            Try again
          </Button>
          <StartError message={startError} />
        </div>
      );
    case "idle": {
      const upToDate = status.behind === 0 || status.latest.sha === status.running;
      if (upToDate) {
        return (
          <MenuRow onClick={onReload}>
            <RotateCwIcon aria-hidden />
            <MenuRowText
              title="Up to date · Reload"
              subtitle={`Running ${shortSha(status.running)}`}
            />
          </MenuRow>
        );
      }
      return (
        <div className="flex flex-col gap-1">
          <MenuRow onClick={onUpdate} disabled={starting}>
            {starting ? <Spinner /> : <ArrowUpCircleIcon aria-hidden />}
            <MenuRowText
              title={`Update to ${shortSha(status.latest.sha)}`}
              subtitle={behindText({ behind: status.behind, subject: status.latest.subject })}
            />
          </MenuRow>
          <StartError message={startError} />
        </div>
      );
    }
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}
