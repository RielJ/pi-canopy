import { Button } from "@/components/ui/button";
import { CopyButton, copyText } from "@/features/files/copy-button";
import { errorMessage } from "@/lib/api/errors";
import type { GraphSync } from "@/features/sync/graph-store";
import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import type { ThreadOverview } from "@pi-canopy/shared/side-panel/side-panel";
import { FileCodeIcon, FolderIcon, FolderLockIcon, HandIcon, WrenchIcon } from "lucide-react";
import { AccessSection } from "./access-section";
import { ChecklistSection } from "./checklist-section";
import { ContextUsageSection } from "./context-usage-section";
import { Attention, Fold } from "./fold";
import { shortOwn, totalCalls } from "./overview-model";
import { PreviewsSection } from "./previews-section";
import { useThreadOverview } from "./queries";
import { SkillsSection, Tag } from "./skills-section";
import { TasksSection } from "./tasks-section";

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function ToolCallsSection({
  threadId,
  toolCalls,
  waiting,
}: {
  threadId: string;
  toolCalls: ThreadOverview["toolCalls"];
  waiting: number;
}) {
  const total = totalCalls(toolCalls);
  if (total === 0 && waiting === 0) return null;
  return (
    <Fold
      fold="tools"
      threadId={threadId}
      icon={WrenchIcon}
      title="Tool calls"
      summary={
        <>
          {total}
          {waiting === 0 ? null : (
            <>
              {" · "}
              <Attention>{waiting} waiting</Attention>
            </>
          )}
        </>
      }
    >
      <ul className="flex flex-wrap gap-1.5">
        {toolCalls.map((each) => (
          <li
            key={each.name}
            className="inline-flex h-6 items-center gap-1.5 rounded-md bg-muted/70 px-2 text-xs whitespace-nowrap"
          >
            <span className="font-mono">{each.name}</span>
            <span className="text-muted-foreground tabular-nums">{each.count}</span>
          </li>
        ))}
        {waiting === 0 ? null : (
          <li className="inline-flex h-6 items-center gap-1.5 rounded-md border border-dashed border-amber-500/45 px-2 text-xs whitespace-nowrap text-amber-600 dark:text-amber-400">
            <HandIcon aria-hidden className="size-3" />
            {waiting} waiting for approval
          </li>
        )}
      </ul>
    </Fold>
  );
}

function OwnRow({ glob }: { glob: string }) {
  const own = shortOwn(glob);
  const Icon = own.folder ? FolderIcon : FileCodeIcon;
  return (
    <li className="group -mx-1.5 flex min-w-0 items-center gap-2 rounded-md py-0.5 pr-0.5 pl-1.5 hover:bg-muted/60">
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" />
      <span title={glob} className="min-w-0 flex-1 truncate font-mono text-xs">
        {own.short}
      </span>
      {own.package === null ? null : <Tag>{own.package}</Tag>}
      <CopyButton
        label={`Copy ${glob}`}
        copy={() => copyText(glob)}
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
      />
    </li>
  );
}

function OwnsSection({ threadId, owns }: { threadId: string; owns: ThreadOverview["owns"] }) {
  if (owns === null) return null;
  return (
    <Fold
      fold="owns"
      threadId={threadId}
      icon={FolderLockIcon}
      title="Owns"
      summary={plural(owns.length, "path")}
    >
      {owns.length === 0 ? (
        <p className="text-xs text-muted-foreground">No paths. This node may edit anywhere.</p>
      ) : (
        <ul className="flex flex-col">
          {owns.map((glob) => (
            <OwnRow key={glob} glob={glob} />
          ))}
        </ul>
      )}
    </Fold>
  );
}

/**
 * The side panel's Overview tab (chat side panel SP-5 to SP-12): every section folds, with a
 * summary in its header. Checklist, Context & usage and Tool calls start open.
 */
export function OverviewPanel({
  projectId,
  threadId,
  node,
  graph,
}: {
  projectId: string;
  threadId: string;
  /** The thread's graph node: its activity time refetches the stats; its approvals are counted. */
  node: TreeNode | undefined;
  /** The thread's graph, for a head's checklist of children. */
  graph: GraphSync;
}) {
  const stats = useThreadOverview({ threadId, activityAt: node?.lastActivityAt });
  // Relative times count from when these stats arrived, and move on when they refetch.
  const now = stats.dataUpdatedAt;
  return (
    <div className="flex flex-col pb-4">
      <ChecklistSection threadId={threadId} node={node} graph={graph} stored={stats.data?.todos} />
      <PreviewsSection projectId={projectId} threadId={threadId} />
      {stats.data === undefined ? (
        stats.isError ? (
          <div className="flex flex-col items-start gap-1 px-1.5 py-2 text-xs">
            <p role="alert" className="text-destructive">
              Couldn't load this thread's stats: {errorMessage(stats.error)}
            </p>
            <Button type="button" size="sm" variant="outline" onClick={() => stats.refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          <p className="px-1.5 py-2 text-xs text-muted-foreground">Loading…</p>
        )
      ) : (
        <>
          <ContextUsageSection threadId={threadId} stats={stats.data} now={now} />
          <ToolCallsSection
            threadId={threadId}
            toolCalls={stats.data.toolCalls}
            waiting={node?.approvals?.length ?? 0}
          />
          <OwnsSection threadId={threadId} owns={stats.data.owns} />
          <SkillsSection projectId={projectId} threadId={threadId} skills={stats.data.skills} />
          <AccessSection projectId={projectId} threadId={threadId} access={stats.data.access} />
        </>
      )}
      <TasksSection projectId={projectId} threadId={threadId} />
    </div>
  );
}
