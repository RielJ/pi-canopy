import { Skeleton } from "@/components/ui/skeleton";
import type { SyncStatus } from "@/features/sync/sync-client";
import { cn } from "@/lib/utils";
import type { StatusView } from "@pi-canopy/shared/projects/status-view";
import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";
import {
  type DotTone,
  type StatusValue,
  modelText,
  queueText,
  runsValue,
  serverValue,
  versionValue,
} from "./status-labels";

const DOT_CLASS = {
  done: "bg-status-done",
  attention: "bg-status-attention",
  failed: "bg-status-failed",
  running: "bg-status-running",
  neutral: "bg-status-neutral",
} as const satisfies Record<DotTone, string>;

export interface StatusCardProps {
  projectName: string | undefined;
  onOpenSwitcher: () => void;
  syncStatus: SyncStatus;
  status: { data: StatusView | undefined; isError: boolean; dataUpdatedAt: number };
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-4">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-center justify-end gap-2 text-right">{children}</dd>
    </div>
  );
}

function Dotted({ value }: { value: StatusValue }) {
  return (
    <>
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", DOT_CLASS[value.tone])} />
      <span className="truncate">{value.text}</span>
    </>
  );
}

function Mono({ children, title }: { children: ReactNode; title?: string | undefined }) {
  return (
    <span title={title} className="truncate font-mono text-[0.8125rem]">
      {children}
    </span>
  );
}

function Version({ data, now }: { data: StatusView; now: number }) {
  const value = versionValue(data, now);
  return <Mono title={value.title}>{value.text}</Mono>;
}

/** Fills a row while `/status` loads; says Unavailable when it failed. */
function Pending({ failed }: { failed: boolean }) {
  return failed ? (
    <span className="text-muted-foreground">Unavailable</span>
  ) : (
    <Skeleton className="h-4 w-20" />
  );
}

/**
 * The status card (FR-U1): Project (opens the switcher), Server (the sync socket), Runs, Queue,
 * Version and Model, all but the first two from `/status`. `/status` is polled only while the menu
 * is open.
 */
export function StatusCard({ projectName, onOpenSwitcher, syncStatus, status }: StatusCardProps) {
  const data = status.data;
  return (
    <dl className="flex flex-col rounded-lg bg-muted/50 px-3 py-2 text-sm">
      <Row label="Project">
        <button
          type="button"
          onClick={onOpenSwitcher}
          aria-label={`Project ${projectName ?? "none"}, switch project`}
          className="-mr-1.5 flex min-h-7 min-w-0 items-center gap-1 rounded-md px-1.5 font-medium outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11"
        >
          <span className="truncate">{projectName ?? "None"}</span>
          <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </Row>
      <Row label="Server">
        <Dotted value={serverValue(syncStatus)} />
      </Row>
      <Row label="Runs">
        {data === undefined ? (
          <Pending failed={status.isError} />
        ) : (
          <Dotted value={runsValue(data)} />
        )}
      </Row>
      <Row label="Queue">
        {data === undefined ? <Pending failed={status.isError} /> : <Mono>{queueText(data)}</Mono>}
      </Row>
      <Row label="Version">
        {data === undefined ? (
          <Pending failed={status.isError} />
        ) : (
          <Version data={data} now={status.dataUpdatedAt} />
        )}
      </Row>
      <Row label="Model">
        {data === undefined ? (
          <Pending failed={status.isError} />
        ) : (
          <Mono>{modelText(data.model)}</Mono>
        )}
      </Row>
    </dl>
  );
}
