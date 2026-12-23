import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { ForkBranchView, ForkGroupState } from "@pi-canopy/shared/cards/fork-group";
import type { ForkGroupView } from "@pi-canopy/shared/cards/fork-group";
import { assertNever } from "@pi-canopy/shared/threads/thread-status";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import { CanopyIcon } from "@/lib/icons/canopy-icons";
import { Link } from "@tanstack/react-router";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GitMergeIcon,
  Loader2Icon,
  PlusIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { Markdown } from "@/features/chat/content/markdown";
import { ThreadStatusChip } from "./status-chip";

/** FR-8 state chip text; the reference app calls an open group "In progress". */
export function formatForkGroupState(state: ForkGroupState): string {
  switch (state) {
    case "open":
      return "In progress";
    case "settled":
      return "Settled";
    case "cancelled":
      return "Cancelled";
    default:
      return assertNever(state);
  }
}

const STATE_CHIP: Record<ForkGroupState, string> = {
  open: "bg-status-running/15 text-status-running",
  settled: "bg-status-done/15 text-status-done",
  cancelled: "border-border bg-transparent text-status-neutral",
};

/** A branch that is done or dropped has nothing left to complete, so its row drops the button. */
function isSettledBranch(branch: ForkBranchView): boolean {
  return branch.status.kind === "done" || branch.status.kind === "dropped";
}

/**
 * The row's chip (§12.3): `Completing…` while the completion turn is running, even before its run
 * starts, and `Summary failed` (with the error as its title) once it failed.
 */
function rowChip(branch: ForkBranchView): { status: ThreadStatus; label?: string } {
  switch (branch.completion?.state) {
    case undefined:
      return { status: branch.status };
    case "running":
      return { status: { kind: "completing" } };
    case "failed":
      return {
        status: { kind: "failed", reason: branch.completion.error },
        label: "Summary failed",
      };
    default:
      return assertNever(branch.completion);
  }
}

export type ForkGroupCardActions = {
  /**
   * Starts the branch's completion turn (FR-16). Shown per unsettled row as Complete, or as Retry
   * once a summary failed (a new request clears the failure).
   */
  readonly onComplete?: (branch: ForkBranchView) => void;
  /** Asks to drop the branch (the caller confirms first). Shown per unsettled row. */
  readonly onDrop?: (branch: ForkBranchView) => void;
  /** Only while the group is open. */
  readonly onAddBranch?: (group: ForkGroupView) => void;
  /** Only while the group is open. */
  readonly onCancelFork?: (group: ForkGroupView) => void;
  /** Branch ids whose Complete request is in flight. */
  readonly completing?: ReadonlySet<string>;
  /** Sends a failed split again (W10.4). Without it a failed split shows no Retry. */
  readonly onRetrySplit?: (group: ForkGroupView) => void;
  /** A Retry split request is in flight. */
  readonly retryingSplit?: boolean;
  /** Makes a Done branch active again (W10.5). Shown on rows whose `canReopen` is true. */
  readonly onReopen?: (branch: ForkBranchView) => void;
  /** Branch ids whose Reopen request is in flight. */
  readonly reopening?: ReadonlySet<string>;
  /**
   * Pulls every Done branch summary the parent has not pulled yet (W10.5). Shown as "Pull N
   * completed now" while N is above 0.
   */
  readonly onPullCompleted?: (group: ForkGroupView) => void;
  /** A Pull request is in flight. */
  readonly pulling?: boolean;
};

/** Done branches whose summary the parent has not pulled yet: the N in "Pull N completed now". */
function unpulledDoneCount(group: ForkGroupView): number {
  return group.branches.filter((branch) => branch.status.kind === "done" && !branch.pulled).length;
}

/** The header chip: how many branches are done while the group is open, else the group state. */
function headerChip(group: ForkGroupView): { label: string; className: string } {
  const done = group.branches.filter((branch) => branch.status.kind === "done").length;
  if (group.state === "open" && done > 0) {
    return { label: `${done} complete`, className: STATE_CHIP.settled };
  }
  return { label: formatForkGroupState(group.state), className: STATE_CHIP[group.state] };
}

/** A long group lists this many rows until the user asks for all of them. */
const COLLAPSED_ROWS = 8;

/** Rows kept visible in a collapsed group even past the cut: the user has to act on them. */
function needsAttention(branch: ForkBranchView): boolean {
  return branch.status.kind === "needs_you" || branch.status.kind === "failed";
}

/** The first `COLLAPSED_ROWS` branches plus any later one that needs attention, in group order. */
function collapsedBranches(branches: readonly ForkBranchView[]): readonly ForkBranchView[] {
  return branches.filter((branch, index) => index < COLLAPSED_ROWS || needsAttention(branch));
}

/** localStorage key for a group the user folded on this device. */
function foldedKey(groupId: string): string {
  return `pi-canopy.forkFolded.${groupId}`;
}

function readFolded(groupId: string): boolean {
  try {
    return localStorage.getItem(foldedKey(groupId)) === "1";
  } catch {
    return false;
  }
}

function writeFolded(groupId: string, folded: boolean): void {
  try {
    if (folded) localStorage.setItem(foldedKey(groupId), "1");
    else localStorage.removeItem(foldedKey(groupId));
  } catch {
    // Private mode or a full quota: the fold lasts until the card unmounts.
  }
}

/**
 * Whether the user folded the card: a folded card keeps its header and the rows that need the user,
 * and hides the rest. Remembered per group on this device, so the fold survives a reload.
 */
function useFolded(groupId: string): [boolean, () => void] {
  const [folded, setFolded] = useState(() => readFolded(groupId));
  const toggle = () => {
    const next = !folded;
    writeFolded(groupId, next);
    setFolded(next);
  };
  return [folded, toggle];
}

/**
 * 44px hit areas for the 28px card buttons on phones and touch screens (WCAG 2.5.5), drawn as an
 * invisible pseudo-element so the desktop card keeps its compact look. An absolute `::after`
 * insets from the padding box, 2px inside the 1px borders, so 9px a side gives 26 + 18 = 44.
 * `y` grows height only, for buttons already wider than 44px; `xy` grows both, for the square
 * Drop button.
 */
const HIT = {
  y: "relative max-md:after:absolute max-md:after:inset-x-0 max-md:after:-inset-y-[9px] max-md:after:content-[''] pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-[9px] pointer-coarse:after:content-['']",
  xy: "relative max-md:after:absolute max-md:after:-inset-[9px] max-md:after:content-[''] pointer-coarse:after:absolute pointer-coarse:after:-inset-[9px] pointer-coarse:after:content-['']",
} as const;

/**
 * The fork group card in the parent transcript (FR-8): "Fork · settled/total settled", a chip,
 * Graph, one inner panel per branch, then Add branch and Cancel fork (open groups only).
 * An action's button shows only when its handler is given. A row shows "Waits on:" from `waitsOn`
 * and a collapsed Summary from `summary`, when the server sends them. The header's fold button
 * hides the rows and footer, except rows that need the user (`useFolded`).
 */
export function ForkGroupCard({
  group,
  rootId,
  onComplete,
  onDrop,
  onAddBranch,
  onCancelFork,
  completing,
  onRetrySplit,
  retryingSplit = false,
  onReopen,
  reopening,
  onPullCompleted,
  pulling = false,
}: {
  group: ForkGroupView;
  rootId: string;
} & ForkGroupCardActions) {
  const headingId = useId();
  const open = group.state === "open";
  const chip = headerChip(group);
  const showAdd = open && onAddBranch !== undefined;
  const showCancel = open && onCancelFork !== undefined;
  const unpulled = unpulledDoneCount(group);
  const showPull = unpulled > 0 && onPullCompleted !== undefined;
  const [expanded, setExpanded] = useState(false);
  const [folded, toggleFolded] = useFolded(group.id);
  const long = !folded && group.branches.length > COLLAPSED_ROWS;
  let shown: readonly ForkBranchView[] = group.branches;
  if (folded) shown = group.branches.filter(needsAttention);
  else if (long && !expanded) shown = collapsedBranches(group.branches);
  return (
    <section
      aria-labelledby={headingId}
      data-fork-group={group.id}
      className="@container flex flex-col gap-3 rounded-xl border border-accent-border bg-card p-3 text-card-foreground sm:p-4"
    >
      <header className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className={cn("-my-1 text-muted-foreground", HIT.xy)}
          aria-label={folded ? "Show fork details" : "Hide fork details"}
          aria-expanded={!folded}
          onClick={toggleFolded}
        >
          <ChevronDownIcon
            className={cn(
              "transition-transform motion-reduce:transition-none",
              folded && "-rotate-90",
            )}
          />
        </Button>
        <h3 id={headingId} className="text-sm font-semibold tabular-nums">
          Fork · {group.settled}/{group.total} settled
        </h3>
        <Badge variant="outline" className={cn("border-transparent", chip.className)}>
          {chip.label}
        </Badge>
        <Button
          variant="ghost"
          size="sm"
          className={cn("ml-auto text-muted-foreground", HIT.y)}
          asChild
        >
          <Link from="/p/$projectId" to="/p/$projectId/r/$rootId" params={{ rootId }}>
            <CanopyIcon data-icon="inline-start" />
            Tree
          </Link>
        </Button>
      </header>
      {folded ? null : (
        <SplitLine group={group} onRetrySplit={onRetrySplit} retrying={retryingSplit} />
      )}
      {shown.length === 0 ? null : (
        <ul aria-label="Branches" className="flex flex-col gap-2">
          {shown.map((branch) => (
            <BranchRow
              key={branch.id}
              branch={branch}
              rootId={rootId}
              onComplete={onComplete}
              onDrop={onDrop}
              pending={completing?.has(branch.id) ?? false}
              onReopen={onReopen}
              reopenPending={reopening?.has(branch.id) ?? false}
            />
          ))}
        </ul>
      )}
      {long ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={cn(
            "self-start text-muted-foreground max-md:mb-1.5 pointer-coarse:mb-1.5",
            HIT.y,
          )}
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          <ChevronRightIcon
            data-icon="inline-start"
            className={cn(
              "transition-transform motion-reduce:transition-none",
              expanded && "-rotate-90",
            )}
          />
          {expanded ? "Show fewer" : `Show all ${group.branches.length}`}
        </Button>
      ) : null}
      {!folded && (showAdd || showCancel || showPull) ? (
        <footer className="flex flex-wrap items-center gap-1">
          {showAdd ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={HIT.y}
              onClick={() => onAddBranch(group)}
            >
              <PlusIcon data-icon="inline-start" />
              Add branch
            </Button>
          ) : null}
          {showPull ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn("rounded-full", HIT.y)}
              aria-label={`Pull ${unpulled} completed now`}
              disabled={pulling}
              onClick={() => onPullCompleted(group)}
            >
              {pulling ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <GitMergeIcon data-icon="inline-start" />
              )}
              Pull {unpulled} completed now
            </Button>
          ) : null}
          {showCancel ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn("text-muted-foreground", HIT.y)}
              onClick={() => onCancelFork(group)}
            >
              Cancel fork
            </Button>
          ) : null}
        </footer>
      ) : null}
    </section>
  );
}

/**
 * The group's latest Split with AI (W10.4): "Splitting…" while the splitter runs, then nothing
 * once its drafts are rows; a failure shows its error and Retry.
 */
function SplitLine({
  group,
  onRetrySplit,
  retrying,
}: {
  group: ForkGroupView;
  onRetrySplit: ForkGroupCardActions["onRetrySplit"];
  retrying: boolean;
}) {
  const split = group.split;
  if (split === undefined) return null;
  switch (split.state) {
    case "running":
      return (
        <p role="status" className="flex items-center gap-2 pl-1 text-sm text-status-running">
          <Loader2Icon aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
          Splitting…
        </p>
      );
    case "failed":
      return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-status-failed/30 bg-status-failed/5 px-3 py-2">
          <p role="alert" className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
            <span className="font-medium text-status-failed">Split failed:</span> {split.error}
          </p>
          {onRetrySplit === undefined ? null : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn("rounded-full", HIT.y)}
              aria-label="Retry split"
              disabled={retrying}
              onClick={() => onRetrySplit(group)}
            >
              {retrying ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <RotateCcwIcon data-icon="inline-start" />
              )}
              Retry
            </Button>
          )}
        </div>
      );
    default:
      return assertNever(split);
  }
}

function BranchRow({
  branch,
  rootId,
  onComplete,
  onDrop,
  pending,
  onReopen,
  reopenPending,
}: {
  branch: ForkBranchView;
  rootId: string;
  onComplete: ForkGroupCardActions["onComplete"];
  onDrop: ForkGroupCardActions["onDrop"];
  pending: boolean;
  onReopen: ForkGroupCardActions["onReopen"];
  reopenPending: boolean;
}) {
  const settled = isSettledBranch(branch);
  const chip = rowChip(branch);
  const summaryFailed = branch.completion?.state === "failed";
  const summaryRunning = branch.completion?.state === "running";
  const meta =
    branch.waitsOn.length === 0
      ? undefined
      : `Waits on: ${branch.waitsOn.map((ref) => ref.title).join(", ")}`;
  const summary = branch.summary?.trim();
  return (
    <li
      data-branch={branch.id}
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border bg-card-inner px-3 py-2.5 sm:px-4"
    >
      {/* Narrow cards stack the title over the chip and actions; wide ones share a line, unless a
          long chip would leave the title less than its minimum. */}
      <div className="flex flex-col gap-2 @md:flex-row @md:flex-wrap @md:items-center @md:gap-x-3">
        <Link
          from="/p/$projectId"
          to="/p/$projectId/r/$rootId/t/$threadId"
          params={{ rootId, threadId: branch.id }}
          className="min-w-0 flex-1 text-sm font-semibold @md:min-w-40 [overflow-wrap:anywhere] underline-offset-4 outline-none focus-visible:underline [@media(hover:hover)]:hover:underline"
        >
          {branch.title}
        </Link>
        <span className="flex flex-wrap items-center justify-end gap-2 @md:ml-auto">
          <ThreadStatusChip status={chip.status} label={chip.label} />
          {onComplete === undefined || settled || !summaryFailed ? null : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn("rounded-full", HIT.y)}
              aria-label={`Retry summary for ${branch.title}`}
              disabled={!branch.canComplete || pending}
              onClick={() => onComplete(branch)}
            >
              {pending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <RotateCcwIcon data-icon="inline-start" />
              )}
              Retry
            </Button>
          )}
          {onComplete === undefined || settled || summaryFailed ? null : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn("rounded-full", HIT.y)}
              aria-label={`Complete ${branch.title}`}
              disabled={!branch.canComplete || pending || summaryRunning}
              onClick={() => onComplete(branch)}
            >
              {pending || summaryRunning ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <CheckIcon data-icon="inline-start" />
              )}
              Complete
            </Button>
          )}
          {onReopen === undefined || !branch.canReopen ? null : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn("text-muted-foreground", HIT.y)}
              aria-label={`Reopen ${branch.title}`}
              disabled={reopenPending}
              onClick={() => onReopen(branch)}
            >
              {reopenPending ? <Spinner data-icon="inline-start" /> : null}
              Reopen
            </Button>
          )}
          {onDrop === undefined || settled ? null : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className={cn("text-muted-foreground", HIT.xy)}
              aria-label={`Drop ${branch.title}`}
              title="Drop branch"
              onClick={() => onDrop(branch)}
            >
              <XIcon />
            </Button>
          )}
        </span>
      </div>
      {meta === undefined ? null : (
        <p
          data-branch-meta
          className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]"
        >
          {meta}
        </p>
      )}
      <ReplacedByLine branch={branch} rootId={rootId} />
      {summary === undefined || summary === "" ? null : (
        <details className="group text-sm">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-10 [&::-webkit-details-marker]:hidden [@media(hover:hover)]:hover:text-foreground">
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 transition-transform group-open:rotate-90 motion-reduce:transition-none"
            />
            Summary
          </summary>
          <div className="mt-1.5 text-foreground/90">
            <Markdown text={summary} />
          </div>
        </details>
      )}
    </li>
  );
}

/** Thread-structure FR-R4: a dropped branch whose rebase conflicted links to its replacement. */
function ReplacedByLine({ branch, rootId }: { branch: ForkBranchView; rootId: string }) {
  if (branch.replacedBy === undefined) return null;
  return (
    <p data-branch-replaced className="text-xs leading-relaxed text-muted-foreground">
      Replaced by{" "}
      <Link
        from="/p/$projectId"
        to="/p/$projectId/r/$rootId/t/$threadId"
        params={{ rootId, threadId: branch.replacedBy.id }}
        className="font-medium text-foreground underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [overflow-wrap:anywhere]"
      >
        {branch.replacedBy.title}
      </Link>
    </p>
  );
}
