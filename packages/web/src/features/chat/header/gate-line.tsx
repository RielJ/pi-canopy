import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { contractRequest } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import type { GateView } from "@pi-canopy/shared/contract/threads/gate";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";

/** Tree workflow U1: the gate's one line under a Build thread's title. */
export function gateLineText(gate: GateView): string {
  switch (gate.result) {
    case "pass":
      return gate.reused === undefined
        ? "Checks passed"
        : `Checks passed · ${gate.reused.length} reused`;
    case "fail":
      // No failed command: the reviewer's verdict failed the gate (K8).
      return `Checks failed: ${gate.failed ?? "review"}`;
    case "env":
      return gate.failed === undefined
        ? "Checks could not run"
        : `Checks could not run: ${gate.failed}`;
    case "none":
      return "No checks to run";
  }
}

const TONE: Record<GateView["result"], string> = {
  pass: "text-status-done",
  fail: "text-destructive",
  env: "text-destructive",
  none: "text-muted-foreground",
};

/** Whether the line opens a log: only a failure kept one. */
function hasLog(gate: GateView): boolean {
  return gate.failed !== undefined && (gate.result === "fail" || gate.result === "env");
}

/**
 * Under a Build thread's title, the latest gate on `finish()`: "Checks passed" or "Checks failed:
 * <command>". A failure opens the tail of each failed command's log.
 */
export function GateLine({ threadId, gate }: { threadId: string; gate: GateView }) {
  const text = gateLineText(gate);
  const tone = cn("truncate text-xs leading-5", TONE[gate.result]);
  if (gate.reused !== undefined && gate.reused.length > 0) {
    return <ReusedChecksDialog threadId={threadId} gate={gate} text={text} className={tone} />;
  }
  if (hasLog(gate)) return <GateLogDialog threadId={threadId} text={text} className={tone} />;
  return <p className={tone}>{text}</p>;
}

function elapsed(ms: number): string {
  const seconds = Math.round(ms / 1_000);
  return seconds < 60 ? `${seconds}s` : `${Math.round(seconds / 60)}m`;
}

function ReusedChecksDialog({
  threadId,
  gate,
  text,
  className,
}: {
  threadId: string;
  gate: GateView;
  text: string;
  className: string;
}) {
  const rerun = useMutation({
    mutationFn: () => contractRequest("rerunGate", { params: { id: threadId }, body: {} }),
  });
  return <ReusedChecksDialogBody gate={gate} text={text} className={className} rerun={rerun} />;
}

function ReusedChecksDialogBody({
  gate,
  text,
  className,
  rerun,
}: {
  gate: GateView;
  text: string;
  className: string;
  rerun: {
    mutate(): void;
    readonly isPending: boolean;
    readonly isError: boolean;
    readonly data: GateView | undefined;
  };
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          className={cn(className, "self-start text-left underline-offset-2 hover:underline")}
        >
          {text}
        </button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Check details</DialogTitle>
          <DialogDescription>
            Passing results reused from the shared pi-check ledger.
          </DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[50dvh] flex-col gap-3 overflow-y-auto">
          {gate.reused?.map((entry) => (
            <section key={entry.command} className="rounded-md border p-3">
              <h3 className="font-mono text-xs font-medium">{entry.command}</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {entry.callerRef ?? "Earlier run"} · {elapsed(entry.durationMs)}
              </p>
              <p
                className="mt-1 truncate font-mono text-xs text-muted-foreground"
                title={entry.logPath}
              >
                {entry.logPath}
              </p>
            </section>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={rerun.isPending}
            onClick={() => rerun.mutate()}
          >
            {rerun.isPending ? "Rerunning…" : "Rerun fresh"}
          </Button>
          {rerun.isError ? (
            <p className="text-xs text-destructive">Fresh checks could not run.</p>
          ) : null}
          {rerun.data === undefined ? null : (
            <p className={cn("text-xs", TONE[rerun.data.result])}>{gateLineText(rerun.data)}</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function GateLogDialog({
  threadId,
  text,
  className,
}: {
  threadId: string;
  text: string;
  className: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className={cn(className, "self-start text-left underline-offset-2 hover:underline")}
        >
          {text}
        </button>
      </DialogTrigger>
      <DialogContent className="max-h-[80dvh] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Check log</DialogTitle>
          <DialogDescription>The last lines of each command that did not pass.</DialogDescription>
        </DialogHeader>
        {open ? <GateLogBody threadId={threadId} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function GateLogBody({ threadId }: { threadId: string }) {
  const log = useQuery({
    queryKey: ["gate-log", threadId],
    queryFn: ({ signal }) => contractRequest("gateLog", { params: { id: threadId }, signal }),
  });
  if (log.isPending) return <Spinner />;
  if (log.isError) return <p className="text-sm text-destructive">The log could not load.</p>;
  if (log.data.entries.length === 0) {
    return <p className="text-sm text-muted-foreground">No log was kept.</p>;
  }
  return (
    <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
      {log.data.entries.map((entry) => (
        <section key={entry.command} className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">
            {entry.command}
            {entry.exitCode === null ? null : (
              <span className="font-normal text-muted-foreground"> · exit {entry.exitCode}</span>
            )}
          </h3>
          <pre className="max-h-80 overflow-auto rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap">
            {entry.log}
          </pre>
        </section>
      ))}
    </div>
  );
}
