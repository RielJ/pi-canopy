import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { BUILD_UNAVAILABLE } from "@/features/thread-actions";
import type { ForkGroupView } from "@pi-canopy/shared";
import { Link } from "@tanstack/react-router";
import { GitForkIcon, PlayIcon } from "lucide-react";
import { useId } from "react";

/** Branches still open across this thread's open fork groups. */
export function openBranchCount(groups: readonly ForkGroupView[]): number {
  return groups.reduce(
    (sum, group) => (group.state === "open" ? sum + group.total - group.settled : sum),
    0,
  );
}

/** The green fork chip (spec §1): open branches, linking to the root's graph. Hidden at 0. */
export function ForkCountChip({ rootId, count }: { rootId: string; count: number }) {
  if (count <= 0) return null;
  const label = `${count} open branch${count === 1 ? "" : "es"}: open the graph`;
  return (
    <Link
      to="/r/$rootId"
      params={{ rootId }}
      aria-label={label}
      title={label}
      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-status-done/15 px-2 text-xs font-medium text-status-done tabular-nums outline-none hover:bg-status-done/25 focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-10"
    >
      <GitForkIcon aria-hidden className="size-3.5" />
      {count}
    </Link>
  );
}

/**
 * ▷ Build, shown disabled: build mode needs the build queue (M4.2). The wrapper takes focus and
 * hover, since a disabled button gets neither, so the tooltip still explains why.
 */
export function BuildButton({ className }: { className?: string }) {
  const hint = useId();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className={className} aria-describedby={hint}>
          <Button type="button" variant="outline" disabled className="pointer-coarse:h-10">
            <PlayIcon />
            Build
          </Button>
          <span id={hint} className="sr-only">
            {BUILD_UNAVAILABLE}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{BUILD_UNAVAILABLE}</TooltipContent>
    </Tooltip>
  );
}
