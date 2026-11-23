import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import {
  assertNever,
  type ForkBranchView,
  type ForkGroupState,
  type ForkGroupView,
} from "@pi-canopy/shared";
import { Link } from "@tanstack/react-router";
import { CheckIcon, GitForkIcon, NetworkIcon, PlusIcon, XIcon } from "lucide-react";
import { useId } from "react";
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

export type ForkGroupCardActions = {
  /** Starts the branch's completion turn (FR-16). Shown per unsettled row. */
  readonly onComplete?: (branch: ForkBranchView) => void;
  /** Asks to drop the branch (the caller confirms first). Shown per unsettled row. */
  readonly onDrop?: (branch: ForkBranchView) => void;
  /** Only while the group is open. */
  readonly onAddBranch?: (group: ForkGroupView) => void;
  /** Only while the group is open. */
  readonly onCancelFork?: (group: ForkGroupView) => void;
  /** Branch ids whose Complete request is in flight. */
  readonly completing?: ReadonlySet<string>;
};

/**
 * The fork group card in the parent transcript (FR-8): "Fork · settled/total settled", the group's
 * state chip, one row per branch, then Add branch and Cancel fork (open groups only) and Graph.
 * An action's button shows only when its handler is given.
 */
export function ForkGroupCard({
  group,
  rootId,
  onComplete,
  onDrop,
  onAddBranch,
  onCancelFork,
  completing,
}: { group: ForkGroupView; rootId: string } & ForkGroupCardActions) {
  const headingId = useId();
  const open = group.state === "open";
  return (
    <section
      aria-labelledby={headingId}
      data-fork-group={group.id}
      className="flex flex-col rounded-xl border bg-card text-card-foreground"
    >
      <header className="flex items-center gap-2 px-3 py-2.5">
        <GitForkIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h3 id={headingId} className="text-sm font-medium tabular-nums">
          Fork · {group.settled}/{group.total} settled
        </h3>
        <Badge variant="outline" className={cn("ml-auto", STATE_CHIP[group.state])}>
          {formatForkGroupState(group.state)}
        </Badge>
      </header>
      {group.branches.length === 0 ? null : (
        <ul aria-label="Branches" className="flex flex-col divide-y border-y">
          {group.branches.map((branch) => (
            <BranchRow
              key={branch.id}
              branch={branch}
              rootId={rootId}
              onComplete={onComplete}
              onDrop={onDrop}
              pending={completing?.has(branch.id) ?? false}
            />
          ))}
        </ul>
      )}
      <footer
        className={cn(
          "flex flex-wrap items-center gap-1 px-1.5 py-1.5",
          group.branches.length === 0 && "border-t",
        )}
      >
        {open && onAddBranch !== undefined ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onAddBranch(group)}>
            <PlusIcon data-icon="inline-start" />
            Add branch
          </Button>
        ) : null}
        {open && onCancelFork !== undefined ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onCancelFork(group)}>
            <XIcon data-icon="inline-start" />
            Cancel fork
          </Button>
        ) : null}
        <Button variant="ghost" size="sm" className="ml-auto" asChild>
          <Link to="/r/$rootId" params={{ rootId }}>
            <NetworkIcon data-icon="inline-start" />
            Graph
          </Link>
        </Button>
      </footer>
    </section>
  );
}

function BranchRow({
  branch,
  rootId,
  onComplete,
  onDrop,
  pending,
}: {
  branch: ForkBranchView;
  rootId: string;
  onComplete: ForkGroupCardActions["onComplete"];
  onDrop: ForkGroupCardActions["onDrop"];
  pending: boolean;
}) {
  const settled = isSettledBranch(branch);
  return (
    <li
      data-branch={branch.id}
      className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5"
    >
      <Link
        to="/r/$rootId/t/$threadId"
        params={{ rootId, threadId: branch.id }}
        className="min-w-0 flex-1 basis-40 truncate text-sm underline-offset-4 outline-none focus-visible:underline [@media(hover:hover)]:hover:underline"
      >
        {branch.title}
      </Link>
      <span className="flex shrink-0 items-center gap-2">
        <ThreadStatusChip status={branch.status} />
        {onComplete === undefined || settled ? null : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label={`Complete ${branch.title}`}
            disabled={!branch.canComplete || pending}
            onClick={() => onComplete(branch)}
          >
            {pending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <CheckIcon data-icon="inline-start" />
            )}
            Complete
          </Button>
        )}
        {onDrop === undefined || settled ? null : (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Drop ${branch.title}`}
            title="Drop branch"
            onClick={() => onDrop(branch)}
          >
            <XIcon />
          </Button>
        )}
      </span>
    </li>
  );
}
