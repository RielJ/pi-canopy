import { Button } from "@/components/ui/button";
import { CopyButton, copyText } from "@/features/files/copy-button";
import { useProjectSettings } from "@/features/settings/queries";
import { KIND_ICONS, KIND_LABELS } from "@/features/tasks/task-kind";
import { useTasks } from "@/features/tasks/queries";
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import type { GraphSync } from "@/features/sync/graph-store";
import type { GraphNode } from "@pi-canopy/shared/api/views";
import type { ThreadStats } from "@pi-canopy/shared/tree-metrics/thread-stats";
import { Link } from "@tanstack/react-router";
import {
  FileCodeIcon,
  FolderIcon,
  FolderLockIcon,
  HandIcon,
  SproutIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { useMemo } from "react";
import { ChecklistSection } from "./checklist-section";
import { ContextUsageSection } from "./context-usage-section";
import { Attention, Fold } from "./fold";
import { linkedSeeds, shortOwn, totalCalls, type SeedLink } from "./overview-model";
import { useThreadStats } from "./queries";
import { ROW_BUTTON, SkillsSection, Tag } from "./skills-section";

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function ToolCallsSection({
  threadId,
  toolCalls,
  waiting,
}: {
  threadId: string;
  toolCalls: ThreadStats["toolCalls"];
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
      defaultOpen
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

function OwnsSection({ threadId, owns }: { threadId: string; owns: ThreadStats["owns"] }) {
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

const LINK_LABEL = {
  working: "Working on",
  worked: "Worked on",
  filed: "Filed",
} as const satisfies Record<SeedLink, string>;

function SeedsSection({ projectId, threadId }: { projectId: string; threadId: string }) {
  const tasks = useTasks(projectId);
  const seeds = useMemo(() => linkedSeeds(tasks.data ?? [], threadId), [tasks.data, threadId]);
  if (seeds.length === 0) return null;
  return (
    <Fold
      fold="seeds"
      threadId={threadId}
      icon={SproutIcon}
      title="Seeds"
      summary={`${seeds.length} linked`}
    >
      <ul className="flex flex-col">
        {seeds.map(({ task, link }) => {
          const Icon = KIND_ICONS[task.kind];
          const closed = task.closed !== null;
          return (
            <li key={task.id}>
              <Link
                to="/p/$projectId/tracker"
                params={{ projectId }}
                search={{ task: task.id }}
                className={ROW_BUTTON}
              >
                <Icon
                  aria-label={KIND_LABELS[task.kind]}
                  className="size-3.5 shrink-0 text-muted-foreground/70"
                />
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    closed && "text-muted-foreground line-through",
                  )}
                >
                  {task.title}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{LINK_LABEL[link]}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Fold>
  );
}

function AllowlistSection({ projectId, threadId }: { projectId: string; threadId: string }) {
  const settings = useProjectSettings(projectId);
  const commands = settings.data?.settings.runCommands;
  if (commands === undefined) return null;
  return (
    <Fold
      fold="commands"
      threadId={threadId}
      icon={TerminalIcon}
      title="Allowed commands"
      summary={commands.length}
    >
      {commands.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          None yet. Add one with Always allow on an approval card.
        </p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {commands.map((command) => (
            <li key={JSON.stringify(command)} className="font-mono text-xs wrap-anywhere">
              {command.join(" ")}
            </li>
          ))}
        </ul>
      )}
      <Link
        to="/p/$projectId/settings"
        params={{ projectId }}
        hash="allowed-commands"
        className="mt-2 inline-block text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      >
        Edit in project settings
      </Link>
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
  node: GraphNode | undefined;
  /** The thread's graph, for a head's checklist of children. */
  graph: GraphSync;
}) {
  const stats = useThreadStats({ threadId, activityAt: node?.lastActivityAt });
  // Relative times count from when these stats arrived, and move on when they refetch.
  const now = stats.dataUpdatedAt;
  return (
    <div className="flex flex-col pb-4">
      <ChecklistSection threadId={threadId} node={node} graph={graph} stored={stats.data?.todos} />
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
        </>
      )}
      <SeedsSection projectId={projectId} threadId={threadId} />
      <AllowlistSection projectId={projectId} threadId={threadId} />
    </div>
  );
}
