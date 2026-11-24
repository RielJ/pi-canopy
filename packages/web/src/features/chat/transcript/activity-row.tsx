import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { MessageActionsMenu } from "@/features/thread-actions/thread-actions-menu";
import { ChevronRightIcon } from "lucide-react";
import { memo } from "react";
import {
  activityCounts,
  activityTargets,
  formatCallCount,
  type ActivityItem,
  type AssistantRowItem,
} from "./activity";
import { ASSISTANT_CARD, AssistantParts, UsageFooter } from "./message-rows";
import { assistantText } from "./transcript-model";

/** One reply's tool blocks (and thinking) inside an expanded group; kept while the group grows. */
const ActivityParts = memo(function ActivityParts({ row }: { row: AssistantRowItem }) {
  return (
    <AssistantParts
      content={row.message.content}
      results={row.results}
      durationMs={row.message.durationMs}
    />
  );
});

/**
 * FR-30a: four or more tool calls in a row as one collapsed line, "2 globs, 1 grep, 1 command ·
 * src/a.ts, TODO +2". Expanded, it shows each call's tool block. The card keeps one usage footer
 * and one ⋯ menu, both for the group's last reply: "Fork from here" forks after the whole run.
 */
export function ActivityRow({
  item,
  open,
  onOpenChange,
}: {
  item: ActivityItem;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const last = item.rows.at(-1);
  const targets = activityTargets(item.calls);
  return (
    <div
      className={cn("group/row relative flex min-w-0 flex-col gap-3", ASSISTANT_CARD)}
      data-role="assistant"
    >
      <Collapsible open={open} onOpenChange={onOpenChange}>
        <CollapsibleTrigger className="group flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded-md text-left text-sm text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
          />
          <span className="min-w-0 flex-1 truncate" data-testid="activity-summary">
            <span className="font-medium text-foreground">{activityCounts(item.calls)}</span>
            {targets === "" ? null : (
              <>
                {" · "}
                <span className="font-mono text-xs">{targets}</span>
              </>
            )}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3 flex flex-col gap-3">
          {item.rows.map((row) => (
            <ActivityParts key={row.key} row={row} />
          ))}
        </CollapsibleContent>
      </Collapsible>
      {item.runningCount === undefined ? null : (
        <p className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
          <Spinner className="size-3.5" />
          {formatCallCount(item.runningCount)}
        </p>
      )}
      {last === undefined ? null : (
        <>
          <UsageFooter message={last.message} />
          <div className="absolute right-2 bottom-2 sm:right-3 sm:bottom-3">
            <MessageActionsMenu entryId={last.key} text={assistantText(last.message)} />
          </div>
        </>
      )}
    </div>
  );
}
