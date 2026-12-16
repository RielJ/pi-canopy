import type {
  BackgroundMemberStatus,
  BackgroundMemberView,
  BackgroundRunView,
} from "@pi-canopy/shared/background-runs/background-run";
import { isRunLive } from "@pi-canopy/shared/background-runs/background-run";
import { money } from "@pi-canopy/shared/tree-metrics/tree-budget";
import { Columns3Icon, LayersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDuration } from "@/features/chat/transcript/thinking";
import { formatTokens } from "@/features/chat/transcript/transcript-model";
import { useNow } from "@/features/chat-list/use-now";
import { cn } from "@/lib/utils";
import {
  STATUS_WORD,
  memberElapsed,
  runCost,
  runElapsed,
  runSummary,
  runToolName,
  shortModel,
  taskLine,
} from "./run-model";

export const STATUS_COLOR: Record<BackgroundMemberStatus, string> = {
  running: "text-status-running",
  done: "text-status-done",
  error: "text-destructive",
};

/** A member's status as a colored dot and word; the dot pulses while it runs. */
export function MemberStatus({ status }: { status: BackgroundMemberStatus }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-xs whitespace-nowrap",
        STATUS_COLOR[status],
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full bg-current",
          status === "running" && "motion-safe:animate-pulse",
        )}
      />
      {STATUS_WORD[status]}
    </span>
  );
}

/** One dot per member in its status color: the run at a glance (card header, status line). */
export function MemberDots({ run }: { run: BackgroundRunView }) {
  return (
    <span aria-hidden className="inline-flex gap-[3px]">
      {run.members.map((member) => (
        <span
          key={member.key}
          className={cn("block size-1.5 rounded-full bg-current", STATUS_COLOR[member.status])}
        />
      ))}
    </span>
  );
}

function MemberRow({
  member,
  now,
  onPeek,
}: {
  member: BackgroundMemberView;
  now: number;
  onPeek: ((key: string) => void) | undefined;
}) {
  const cells = (
    <>
      <span className="col-start-1 row-start-1 truncate font-medium @lg:col-auto @lg:row-auto">
        {member.label}
        {member.followups === 0 ? null : (
          <span title="Follow-ups" className="ml-1 text-muted-foreground tabular-nums">
            +{member.followups}
          </span>
        )}
      </span>
      <span
        title={member.model}
        className="col-start-1 row-start-2 truncate text-xs text-muted-foreground @lg:col-auto @lg:row-auto"
      >
        {shortModel(member.model)}
      </span>
      <span className="col-start-2 row-start-1 @lg:col-auto @lg:row-auto">
        <MemberStatus status={member.status} />
      </span>
      <span className="col-span-2 col-start-2 row-start-2 truncate font-mono text-xs text-muted-foreground @lg:col-auto @lg:row-auto">
        {member.status === "error" ? (member.failure ?? "") : (member.lastLine ?? "")}
      </span>
      <span className="col-start-3 row-start-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums @lg:col-auto @lg:row-auto">
        {formatDuration(memberElapsed(member, now))}
        <span className="hidden @lg:inline"> · {formatTokens(member.tokens)}</span> ·{" "}
        {money(member.cost)}
      </span>
    </>
  );
  const grid =
    "grid w-full grid-cols-[5rem_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 border-t px-3 py-1.5 text-left text-[13px] @lg:grid-cols-[4.5rem_7rem_5rem_minmax(0,1fr)_auto]";
  if (onPeek === undefined) return <div className={grid}>{cells}</div>;
  return (
    <button
      type="button"
      aria-label={`Peek ${member.label}, ${member.model}, ${STATUS_WORD[member.status]}`}
      className={cn(
        grid,
        "hover:bg-accent/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
      )}
      onClick={() => onPeek(member.key)}
    >
      {cells}
    </button>
  );
}

/**
 * One background run (`plan_multi`, `review_multi`, a headless `subagent`) at the call that
 * started it: the task, then one row per member with its model, status, last output line, time,
 * tokens and cost. Times tick while a member runs.
 */
export function RunCard({
  run,
  onPeek,
  onCompare,
}: {
  run: BackgroundRunView;
  /** Opens the member's peek view; rows are plain text without it. */
  onPeek?: (key: string) => void;
  onCompare?: () => void;
}) {
  const live = isRunLive(run);
  const now = useNow(live ? 1000 : 60_000);
  const tool = runToolName(run);
  return (
    <section
      aria-label={`${tool} run`}
      data-run-id={run.runId}
      className="@container overflow-hidden rounded-xl border bg-card text-card-foreground"
    >
      <header className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 px-3 pt-2.5 pb-2 text-[13px]">
        <LayersIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="font-mono text-xs">{tool}</span>
        <span className="min-w-0 flex-[1_1_12rem] truncate">{taskLine(run.task)}</span>
        <MemberDots run={run} />
        <span className="text-xs text-muted-foreground tabular-nums">
          {formatDuration(runElapsed(run, now))} · {money(runCost(run))}
        </span>
      </header>
      {run.members.map((member) => (
        <MemberRow key={member.key} member={member} now={now} onPeek={onPeek} />
      ))}
      <footer className="flex items-center gap-2 border-t px-3 py-1.5 text-xs text-muted-foreground">
        <span className="truncate">{runSummary(run)}</span>
        {onCompare === undefined || run.members.length < 2 ? null : (
          <Button variant="outline" size="sm" className="ml-auto h-7" onClick={onCompare}>
            <Columns3Icon aria-hidden />
            Compare
          </Button>
        )}
      </footer>
    </section>
  );
}
