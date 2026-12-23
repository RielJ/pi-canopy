/**
 * Decision mode's non-blocking half (option1-rewrite.md, "Decision mode"): background runs,
 * proposed threads and the queued message stay inline at the turn that made them, and this one
 * line above the composer counts them ("plan_multi 1/4 · 3 proposals · 1 queued"). Each segment
 * scrolls to its card and flashes it.
 */
import { useBackgroundRuns } from "@/features/background-runs/background-runs-api";
import { MemberDots } from "@/features/background-runs/run-card";
import { runProgress, runToolName } from "@/features/background-runs/run-model";
import { drawsAtBottom } from "@/features/plans/plans-context";
import type { ThreadSync } from "@/features/sync/thread-store";
import { isRunLive, type BackgroundRun } from "@pi-canopy/shared/background-runs/background-runs";
import { ClockIcon, GitForkIcon, type LucideIcon } from "lucide-react";
import { useCallback, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { useStore } from "zustand";
import { chatRoot, useScroller } from "../transcript/scroll/scroller";
import { useTranscriptNav, type TranscriptNav } from "../transcript/scroll/transcript-nav";

/** What a segment jumps to: the element under the last row with this `data-decision-target`. */
export type DecisionTarget = "proposals" | "queued";

type Segment = { target: DecisionTarget; icon: LucideIcon; label: string };

/** The segments for `proposals` pending plans and a queued message; empty when neither. */
export function statusSegments({
  proposals,
  queued,
}: {
  proposals: number;
  queued: boolean;
}): Segment[] {
  return [
    ...(proposals === 0
      ? []
      : [
          {
            target: "proposals" as const,
            icon: GitForkIcon,
            label: `${proposals} ${proposals === 1 ? "proposal" : "proposals"}`,
          },
        ]),
    ...(queued ? [{ target: "queued" as const, icon: ClockIcon, label: "1 queued" }] : []),
  ];
}

const FLASH: Keyframe[] = [
  { boxShadow: "0 0 0 2px var(--color-primary)" },
  { boxShadow: "0 0 0 2px transparent" },
];

/** Frames to wait for a row scrolled to by index to draw its card. */
const MAX_FRAMES = 30;

/**
 * Scrolls `find`'s card into view and flashes it. When it is not drawn yet (the list draws only
 * rows near the view), `reveal` brings it in first and the card is looked for each frame.
 */
function jumpTo(find: () => HTMLElement | null, reveal: (() => void) | undefined) {
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  const show = (element: HTMLElement) => {
    element.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
    if (!still) element.animate?.(FLASH, { duration: 1200, easing: "ease-out" });
  };
  const element = find();
  if (element !== null) return show(element);
  reveal?.();
  let frames = 0;
  const look = () => {
    const later = find();
    if (later !== null) return show(later);
    frames += 1;
    if (frames < MAX_FRAMES) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

const NO_RUN_ROWS: ReadonlyMap<string, number> = new Map();

/** The row of each run's starting call, as the transcript wrote it to the nav store. */
function useRunRows(nav: TranscriptNav | null): ReadonlyMap<string, number> {
  const subscribe = useCallback(
    (onChange: () => void) => nav?.store.subscribe(onChange) ?? (() => {}),
    [nav],
  );
  return useSyncExternalStore(subscribe, () => nav?.store.getState().runRows ?? NO_RUN_ROWS);
}

/** The thread's runs with a member still going, oldest first. */
function useLiveRuns(threadId: string, runRows: ReadonlyMap<string, number>) {
  const expected = useMemo(() => new Set(runRows.keys()), [runRows]);
  const { data: runs } = useBackgroundRuns(threadId, expected);
  return useMemo(() => (runs ?? []).filter(isRunLive), [runs]);
}

function SegmentButton({
  onClick,
  label,
  children,
}: {
  onClick: () => void;
  /** The accessible name when the visible text alone reads badly. */
  label?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      className="flex min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function RunSegment({ run, onClick }: { run: BackgroundRun; onClick: () => void }) {
  return (
    <SegmentButton onClick={onClick} label={`${runToolName(run)}, ${runProgress(run)} finished`}>
      <MemberDots run={run} />
      <span className="font-mono">{runToolName(run)}</span>
      <span className="tabular-nums">{runProgress(run)}</span>
    </SegmentButton>
  );
}

export function StatusLine({
  store,
  threadId,
  queued,
}: {
  store: ThreadSync["store"];
  threadId: string;
  queued: boolean;
}) {
  const nav = useTranscriptNav();
  const chat = chatRoot(useScroller() ?? null);
  const runRows = useRunRows(nav);
  const runs = useLiveRuns(threadId, runRows);
  const proposals = useStore(store, (state) => state.plans.filter(drawsAtBottom).length);
  const segments = statusSegments({ proposals, queued });
  if (runs.length === 0 && segments.length === 0) return null;
  const items: { key: string; node: ReactNode }[] = [
    ...runs.map((run) => ({
      key: `run-${run.runId}`,
      node: (
        <RunSegment
          run={run}
          onClick={() => {
            const row = runRows.get(run.runId);
            jumpTo(
              () => chat.querySelector(`[data-run-id="${CSS.escape(run.runId)}"]`),
              row === undefined ? undefined : () => nav?.scrollToRow(row),
            );
          }}
        />
      ),
    })),
    ...segments.map(({ target, icon: Icon, label }) => ({
      key: target,
      node: (
        <SegmentButton
          // The list draws its footer only near the end: go there, then look again.
          onClick={() =>
            jumpTo(
              () => chat.querySelector(`[data-decision-target="${target}"]`),
              nav?.scrollToLatest,
            )
          }
        >
          <Icon aria-hidden className="size-3.5 shrink-0" />
          {label}
        </SegmentButton>
      ),
    })),
  ];
  return (
    <nav
      aria-label="Waiting in the chat"
      className="mx-auto mb-1.5 flex w-full max-w-3xl min-w-0 flex-wrap items-center gap-1 px-4 text-xs text-muted-foreground"
    >
      {items.map(({ key, node }, index) => (
        <span key={key} className="flex min-w-0 items-center gap-1">
          {index === 0 ? null : <span aria-hidden>·</span>}
          {node}
        </span>
      ))}
    </nav>
  );
}
