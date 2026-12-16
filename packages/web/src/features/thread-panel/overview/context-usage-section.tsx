import { formatRelativeTime } from "@/features/chat-list/relative-time";
import { formatWorked } from "@/features/chat/transcript/turn-work";
import { cn } from "@/lib/utils";
import { money } from "@pi-canopy/shared/tree-metrics/tree-budget";
import type { ThreadOverview } from "@pi-canopy/shared/contract/side-panel/side-panel";
import { GaugeIcon } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { Attention, Fold } from "./fold";
import {
  cacheHitPercent,
  contextBar,
  formatReadout,
  promptMix,
  type PromptPart,
} from "./overview-model";

/** The block's one large number, with a muted tail ("86.4k of 200k"). */
function Headline({ value, tail }: { value: string; tail?: string }) {
  return (
    <span className="text-[15px] font-medium tracking-tight tabular-nums">
      {value}
      {tail === undefined ? null : (
        <span className="text-small font-normal tracking-normal text-muted-foreground">
          {" "}
          {tail}
        </span>
      )}
    </span>
  );
}

/** The figure on the headline's right ("43% used"). */
function Side({ value, label }: { value: string; label: string }) {
  return (
    <span className="text-xs text-muted-foreground tabular-nums">
      <span className="font-medium text-foreground">{value}</span> {label}
    </span>
  );
}

function ContextBlock({ context }: { context: NonNullable<ThreadOverview["context"]> }) {
  const bar = contextBar(context);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <Headline value={bar.tokens} tail={bar.window === null ? undefined : `of ${bar.window}`} />
        {bar.percent === null ? null : <Side value={`${bar.percent}%`} label="used" />}
      </div>
      <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/70">
        {context.model}
      </p>
      {bar.percent === null ? null : (
        <div
          role="meter"
          aria-label="Context used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={bar.percent}
          aria-valuetext={`${bar.tokens} of ${bar.window ?? "?"}`}
          className="relative mt-2 h-1.5 rounded-full bg-muted"
        >
          <div
            className={cn(
              "absolute inset-y-0 left-0 rounded-full transition-[width] duration-300 motion-reduce:transition-none",
              bar.compactionSoon ? "bg-amber-500" : "bg-foreground/70",
            )}
            style={{ width: `${bar.percent}%` }}
          />
          {bar.compactMarker === null ? null : (
            <div
              aria-hidden
              className="absolute -inset-y-[3px] w-0.5 rounded-full bg-amber-500"
              style={{ left: `${bar.compactMarker}%` }}
            />
          )}
        </div>
      )}
      {bar.compactAt === null ? null : (
        <p className="mt-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="h-2.5 w-0.5 rounded-full bg-amber-500" />
            Compacts at {bar.compactAt}
          </span>
          {bar.compactionSoon ? (
            <Attention>Compaction soon</Attention>
          ) : bar.untilCompaction === null ? null : (
            <span>{bar.untilCompaction} left</span>
          )}
        </p>
      )}
    </div>
  );
}

const PART_LABELS = {
  cacheRead: "Cache read",
  cacheWrite: "Cache write",
  input: "Uncached input",
} as const satisfies Record<PromptPart["kind"], string>;

const PART_COLORS = {
  cacheRead: "bg-chart-1",
  cacheWrite: "bg-chart-5",
  input: "bg-foreground/55",
} as const satisfies Record<PromptPart["kind"], string>;

function LegendRow({ swatch, label, value }: { swatch: ReactNode; label: string; value: string }) {
  return (
    <>
      {swatch}
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right tabular-nums">{value}</dd>
    </>
  );
}

/** The thread's spend; a dash when the harness reports no cost. */
function usageCost(usage: NonNullable<ThreadOverview["usage"]>): string {
  return usage.cost === null ? "—" : money(usage.cost);
}

function UsageBlock({ usage }: { usage: NonNullable<ThreadOverview["usage"]> }) {
  const hit = cacheHitPercent(usage);
  const mix = promptMix(usage);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <Headline value={usageCost(usage)} />
        {hit === null ? null : <Side value={`${hit}%`} label="from cache" />}
      </div>
      {mix.length === 0 ? null : (
        <div aria-hidden className="mt-2 flex h-1.5 gap-0.5 overflow-hidden rounded-full">
          {mix.map((part) =>
            part.tokens === 0 ? null : (
              <span
                key={part.kind}
                className={cn("min-w-[3px]", PART_COLORS[part.kind])}
                style={{ flexGrow: part.percent }}
              />
            ),
          )}
        </div>
      )}
      <dl className="mt-2.5 grid grid-cols-[8px_1fr_auto] items-center gap-x-2 gap-y-1 text-xs">
        {mix.map((part) => (
          <Fragment key={part.kind}>
            <LegendRow
              swatch={
                <span aria-hidden className={cn("size-2 rounded-xs", PART_COLORS[part.kind])} />
              }
              label={PART_LABELS[part.kind]}
              value={formatReadout(part.tokens)}
            />
          </Fragment>
        ))}
        <LegendRow
          swatch={
            <span aria-hidden className="size-2 rounded-xs ring-[1.5px] ring-border ring-inset" />
          }
          label="Output"
          value={formatReadout(usage.output)}
        />
      </dl>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 truncate font-medium tabular-nums">{value}</dd>
    </div>
  );
}

/**
 * Context & usage (SP-5, SP-6, SP-8) as a readout: one large number per block with its share on
 * the right, a caption under each bar, and the turns, working time and last run in a strip.
 */
export function ContextUsageSection({
  threadId,
  stats,
  now,
}: {
  threadId: string;
  stats: ThreadOverview;
  /** When these stats arrived, for "Last ran". */
  now: number;
}) {
  const { context, usage } = stats;
  const percent = context === null ? null : contextBar(context).percent;
  const cost = usage === null ? "—" : usageCost(usage);
  return (
    <Fold
      fold="context"
      threadId={threadId}
      icon={GaugeIcon}
      title="Context & usage"
      summary={percent === null ? cost : `${percent}% · ${cost}`}
    >
      {context === null ? (
        <p className="text-xs text-muted-foreground">No requests yet.</p>
      ) : (
        <ContextBlock context={context} />
      )}
      {usage === null ? null : (
        <>
          <div className="my-3.5 h-px bg-border/70" />
          <UsageBlock usage={usage} />
        </>
      )}
      {stats.turns === 0 ? null : (
        <dl className="mt-3.5 grid grid-cols-3 gap-2 border-t border-border/70 pt-3">
          <Fact label="Turns" value={String(stats.turns)} />
          <Fact label="Working" value={formatWorked(stats.workingMs)} />
          {stats.lastRunAt === null ? null : (
            <Fact label="Last ran" value={formatRelativeTime(stats.lastRunAt, now)} />
          )}
        </dl>
      )}
    </Fold>
  );
}
