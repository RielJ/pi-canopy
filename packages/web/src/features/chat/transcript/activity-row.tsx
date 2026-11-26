import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { MessageActionsMenu } from "@/features/thread-actions/thread-actions-menu";
import { ChevronRightIcon, TelescopeIcon } from "lucide-react";
import { memo } from "react";
import {
  activityCounts,
  activityTargets,
  formatCallCount,
  type ActivityItem,
  type AssistantRowItem,
} from "./activity";
import { AssistantParts, MENU_AT_FOOTER, UsageFooter } from "./message-rows";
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
 * FR-30a: a run of reads and searches as one collapsed line, "Explored 3 files, 1 search ·
 * src/a.ts, TODO +2", drawn like a tool line. Expanded, it shows each call's line. When the group ends its turn it
 * keeps one usage line and one ⋯ menu, both for its last reply: "Fork from here" forks after the
 * whole run.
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
    <div className="group/row relative flex min-w-0 flex-col gap-2" data-role="assistant">
      <Collapsible open={open} onOpenChange={onOpenChange}>
        <CollapsibleTrigger className="group -mx-1.5 flex min-h-8 w-[calc(100%+0.75rem)] min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-sm text-muted-foreground outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50">
          <TelescopeIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate" data-testid="activity-summary">
            <span>{activityCounts(item.calls)}</span>
            {targets === "" ? null : (
              <>
                {" · "}
                <span className="font-mono text-xs">{targets}</span>
              </>
            )}
          </span>
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
          />
        </CollapsibleTrigger>
        {/* The calls hang off a short rule under the summary's icon. */}
        <CollapsibleContent className="mt-1 ml-[0.1875rem] flex flex-col gap-0.5 border-l pl-3">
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
