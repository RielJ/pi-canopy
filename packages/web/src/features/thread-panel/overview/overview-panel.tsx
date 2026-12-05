import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { formatRelativeTime } from "@/features/chat-list/relative-time";
import { formatWorked } from "@/features/chat/transcript/turn-work";
import { formatTokens } from "@/features/chat/transcript/transcript-model";
import { useProjectSettings } from "@/features/settings/queries";
import { KIND_ICONS, KIND_LABELS } from "@/features/tasks/task-kind";
import { useTasks } from "@/features/tasks/queries";
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import type { GraphSync } from "@/features/sync/graph-store";
import type { GraphNode } from "@pi-canopy/shared/api/views";
import { money } from "@pi-canopy/shared/tree-metrics/tree-budget";
import type { ThreadSkillsView, ThreadStats } from "@pi-canopy/shared/tree-metrics/thread-stats";
import { Link } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { useId, useMemo, useState, type ReactNode } from "react";
import {
  cacheHitPercent,
  contextBar,
  linkedSeeds,
  totalCalls,
  type SeedLink,
} from "./overview-model";
import { ChecklistSection } from "./checklist-section";
import { useThreadStats } from "./queries";

/** A labelled Overview section, in the lineage list's style. */
function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1.5 px-2">
      <div className="section-label flex items-baseline justify-between gap-2">
        <h3 id={id}>{title}</h3>
        {aside === undefined ? null : (
          <span className="font-mono tracking-normal normal-case tabular-nums">{aside}</span>
        )}
      </div>
      {children}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono text-xs tabular-nums">{value}</dd>
    </div>
  );
}

function ContextSection({ context }: { context: ThreadStats["context"] }) {
  if (context === null) {
    return (
      <Section title="Context">
        <p className="text-xs text-muted-foreground">No requests yet.</p>
      </Section>
    );
  }
  const bar = contextBar(context);
  return (
    <Section title="Context" aside={bar.percent === null ? undefined : `${bar.percent}%`}>
      {bar.percent === null ? null : (
        <div
          role="meter"
          aria-label="Context used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={bar.percent}
          className="h-1.5 overflow-hidden rounded-full bg-muted"
        >
          <div
            className={cn(
              "h-full rounded-full transition-[width] duration-300",
              bar.compactionSoon ? "bg-amber-500" : "bg-foreground/70",
            )}
            style={{ width: `${bar.percent}%` }}
          />
        </div>
      )}
      <p className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-mono tabular-nums">{bar.label}</span>
        {bar.compactionSoon ? (
          <span className="text-amber-600 dark:text-amber-400">Compaction soon</span>
        ) : (
          <span className="truncate">{context.model}</span>
        )}
      </p>
    </Section>
  );
}

function UsageSection({ usage }: { usage: ThreadStats["usage"] }) {
  const hit = cacheHitPercent(usage);
  return (
    <Section title="This thread" aside={money(usage.cost)}>
      <dl className="flex flex-col gap-0.5 text-xs">
        <Stat label="Input" value={formatTokens(usage.input)} />
        <Stat label="Output" value={formatTokens(usage.output)} />
        <Stat label="Cache read" value={formatTokens(usage.cacheRead)} />
        <Stat label="Cache write" value={formatTokens(usage.cacheWrite)} />
        {hit === null ? null : <Stat label="Cache hit" value={`${hit}%`} />}
      </dl>
    </Section>
  );
}

function ToolCallsSection({
  toolCalls,
  waiting,
}: {
  toolCalls: ThreadStats["toolCalls"];
  waiting: number;
}) {
  const total = totalCalls(toolCalls);
  if (total === 0 && waiting === 0) return null;
  return (
    <Section title="Tool calls" aside={total}>
      <p className="flex flex-wrap gap-x-2 gap-y-0.5 text-xs">
        {toolCalls.map((each) => (
          <span key={each.name} className="whitespace-nowrap">
            <span className="font-mono">{each.name}</span>{" "}
            <span className="text-muted-foreground tabular-nums">{each.count}</span>
          </span>
        ))}
      </p>
      {waiting === 0 ? null : (
        <p className="text-xs text-amber-600 dark:text-amber-400">{waiting} waiting for approval</p>
      )}
    </Section>
  );
}

function TurnsSection({ stats, now }: { stats: ThreadStats; now: number }) {
  if (stats.turns === 0) return null;
  return (
    <Section title="Turns">
      <dl className="flex flex-col gap-0.5 text-xs">
        <Stat label="Turns" value={String(stats.turns)} />
        <Stat label="Working time" value={formatWorked(stats.workingMs)} />
        {stats.lastRunAt === null ? null : (
          <Stat label="Last ran" value={formatRelativeTime(stats.lastRunAt, now)} />
        )}
      </dl>
    </Section>
  );
}

function OwnsSection({ owns }: { owns: ThreadStats["owns"] }) {
  if (owns === null) return null;
  return (
    <Section title="Owns" aside={owns.length}>
      <ul className="flex flex-col gap-0.5">
        {owns.map((glob) => (
          <li key={glob} className="font-mono text-xs wrap-anywhere">
            {glob}
          </li>
        ))}
      </ul>
    </Section>
  );
}

const MISSING_LABEL = {
  missing: "Not on disk",
  switched_off: "Switched off",
} as const satisfies Record<ThreadSkillsView["missing"][number]["reason"], string>;

function kb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/** A small labelled list inside the Skills section. */
function SkillGroup({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-0.5">
      <p id={id} className="text-[11px] text-muted-foreground">
        {label}
      </p>
      <ul aria-labelledby={id} className="flex flex-col gap-0.5">
        {children}
      </ul>
    </div>
  );
}

function SkillsSection({ skills }: { skills: ThreadSkillsView }) {
  const count = skills.picked.length + skills.read.length + skills.missing.length;
  if (count === 0) return null;
  return (
    <Section title="Skills" aside={skills.picked.length + skills.read.length}>
      {skills.picked.length === 0 ? null : (
        <SkillGroup label="Picked">
          {skills.picked.map((skill) => (
            <li key={skill.name} className="flex items-baseline gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate font-mono">{skill.name}</span>
              {skill.runFirst ? (
                <span className="shrink-0 rounded-sm bg-muted px-1 text-[10px] text-muted-foreground">
                  Run first
                </span>
              ) : null}
              <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                {kb(skill.bytes)}
              </span>
            </li>
          ))}
        </SkillGroup>
      )}
      {skills.read.length === 0 ? null : (
        <SkillGroup label="Read during run">
          {skills.read.map((name) => (
            <li key={name} className="truncate font-mono text-xs">
              {name}
            </li>
          ))}
        </SkillGroup>
      )}
      {skills.missing.length === 0 ? null : (
        <SkillGroup label="Missing">
          {skills.missing.map((skill) => (
            <li
              key={skill.name}
              className="flex items-baseline gap-2 text-xs text-amber-600 dark:text-amber-400"
            >
              <span className="min-w-0 flex-1 truncate font-mono">{skill.name}</span>
              <span className="shrink-0">{MISSING_LABEL[skill.reason]}</span>
            </li>
          ))}
        </SkillGroup>
      )}
    </Section>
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
    <Section title="Seeds" aside={seeds.length}>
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
                className="-mx-2 flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-xs hover:bg-muted focus-visible:bg-muted focus-visible:outline-none pointer-coarse:py-2"
              >
                <Icon aria-label={KIND_LABELS[task.kind]} className="size-3.5 shrink-0" />
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    closed && "text-muted-foreground line-through",
                  )}
                >
                  {task.title}
                </span>
                <span className="shrink-0 text-muted-foreground">{LINK_LABEL[link]}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function AllowlistSection({ projectId }: { projectId: string }) {
  const settings = useProjectSettings(projectId);
  const [open, setOpen] = useState(false);
  const commands = settings.data?.settings.runCommands;
  if (commands === undefined) return null;
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col gap-1.5 px-2">
      <CollapsibleTrigger className="section-label -mx-2 flex items-center gap-1 rounded-md px-2 py-0.5 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3 transition-transform duration-150", open && "rotate-90")}
        />
        <span className="flex-1">Allowed commands</span>
        <span className="font-mono tracking-normal normal-case tabular-nums">
          {commands.length}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-1.5">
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
          className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          Edit in project settings
        </Link>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The side panel's Overview tab (chat side panel SP-5 to SP-12): checklist, context, this thread's
 * usage, tool calls, turns, owns, skills, linked seeds and the project's allowed commands.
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
    <div className="flex flex-col gap-4">
      <ChecklistSection threadId={threadId} node={node} graph={graph} stored={stats.data?.todos} />
      {stats.data === undefined ? (
        stats.isError ? (
          <div className="flex flex-col items-start gap-1 px-2 text-xs">
            <p role="alert" className="text-destructive">
              Couldn't load this thread's stats: {errorMessage(stats.error)}
            </p>
            <Button type="button" size="sm" variant="outline" onClick={() => stats.refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          <p className="px-2 text-xs text-muted-foreground">Loading…</p>
        )
      ) : (
        <>
          <ContextSection context={stats.data.context} />
          <UsageSection usage={stats.data.usage} />
          <ToolCallsSection
            toolCalls={stats.data.toolCalls}
            waiting={node?.approvals?.length ?? 0}
          />
          <TurnsSection stats={stats.data} now={now} />
          <OwnsSection owns={stats.data.owns} />
          <SkillsSection skills={stats.data.skills} />
        </>
      )}
      <SeedsSection projectId={projectId} threadId={threadId} />
      <AllowlistSection projectId={projectId} />
    </div>
  );
}
