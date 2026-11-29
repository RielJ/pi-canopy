import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { MessageActionsMenu } from "@/features/thread-actions/thread-actions-menu";
import { ChevronRightIcon, SearchIcon } from "lucide-react";
import { memo } from "react";
import {
  activityChips,
  activityCounts,
  activityDuration,
  formatCallCount,
  type ActivityItem,
  type AssistantRowItem,
} from "./activity";
import { AssistantParts, MENU_AT_FOOTER, UsageFooter } from "./message-rows";
import { STEP_GRID, StepIcon } from "./step";
import { formatDuration } from "./thinking";
import { assistantText } from "./transcript-model";

/** One reply's steps (thinking and calls) inside an opened group; kept while the group grows. */
const ActivityParts = memo(function ActivityParts({
  row,
  running,
}: {
  row: AssistantRowItem;
  running: boolean;
}) {
  return (
    <AssistantParts
      content={row.message.content}
      results={row.results}
      layout="steps"
      running={running}
      durationMs={row.message.durationMs}
    />
  );
});

/**
 * FR-30a: a run of reads, searches and reading commands as one step on the rail, "Explored 3
 * files, 2 commands", with the time it took (or the run's call count while it runs) at the right
 * and its targets as chips under it. Opened, it shows each call and thinking block as its own
 * step. When the group ends its turn it keeps one usage line and one ⋯ menu, both for its last
 * reply: "Fork from here" forks after the whole run.
 */
export function ActivityRow({
  item,
  open,
  running,
  onOpenChange,
}: {
  item: ActivityItem;
  open: boolean;
  /** The group is part of the run in flight: its thinking stays open. */
  running: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const last = item.rows.at(-1);
  const { chips, rest } = activityChips(item.calls);
  const duration = activityDuration(item.rows);
  return (
    <div className="group/row relative flex min-w-0 flex-col gap-2" data-role="assistant">
      <Collapsible open={open} onOpenChange={onOpenChange} className={STEP_GRID}>
        <StepIcon>{item.runningCount === undefined ? <SearchIcon /> : <Spinner />}</StepIcon>
        <div className="min-w-0">
          <CollapsibleTrigger className="group -mx-1.5 flex min-h-7 w-[calc(100%+0.75rem)] min-w-0 items-center gap-2 rounded-md px-1.5 py-0.5 text-left text-sm text-muted-foreground outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50">
            <span className="min-w-0 truncate" data-testid="activity-summary">
              {activityCounts(item.calls)}
            </span>
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
            />
            <span className="ml-auto shrink-0 font-mono text-xs tabular-nums">
              {item.runningCount === undefined
                ? duration === undefined
                  ? null
                  : formatDuration(duration)
                : formatCallCount(item.runningCount)}
            </span>
          </CollapsibleTrigger>
          {open || chips.length === 0 ? null : (
            <ul aria-label="Explored" className="flex flex-wrap gap-1.5 pt-0.5 pb-1.5">
              {chips.map((chip) => (
                <li
                  key={chip}
                  className="max-w-full truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.71875rem] text-muted-foreground"
                >
                  {chip}
                </li>
              ))}
              {rest === 0 ? null : (
                <li className="px-1 py-0.5 font-mono text-[0.71875rem] text-muted-foreground">
                  +{rest}
                </li>
              )}
            </ul>
          )}
          <CollapsibleContent className="flex flex-col pb-1">
            {item.rows.map((row) => (
              <ActivityParts key={row.key} row={row} running={running} />
            ))}
          </CollapsibleContent>
        </div>
      </Collapsible>
      {last === undefined ? null : (
        <>
          <UsageFooter message={last.message} usage={item.turnEnd} />
          {item.turnEnd ? (
            <div className={MENU_AT_FOOTER}>
              <MessageActionsMenu entryId={last.key} text={assistantText(last.message)} />
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
