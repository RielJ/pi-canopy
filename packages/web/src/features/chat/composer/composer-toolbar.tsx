import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { ForkGroupView } from "@pi-canopy/shared/contract/cards/fork-group";
import { GitForkIcon, PlayIcon } from "lucide-react";
import { ThreadActionsMenu } from "@/features/thread-actions/thread-actions-menu";
import type { ComponentProps } from "react";
import { useComposerActions } from "./composer-actions";

/** Branches still open across this thread's open fork groups. */
export function openBranchCount(groups: readonly ForkGroupView[]): number {
  return groups.reduce(
    (sum, group) => (group.state === "open" ? sum + group.total - group.settled : sum),
    0,
  );
}

/**
 * The green fork chip (spec §1, W10.2): the open branch count. Opens the Lineage & dependencies
 * panel. Hidden at 0.
 */
export function ForkCountChip({
  count,
  onOpen,
}: {
  count: number;
  /** Gets the chip, so focus can return to it when the panel closes. */
  onOpen: (chip: HTMLElement) => void;
}) {
  if (count <= 0) return null;
  const label = `${count} open branch${count === 1 ? "" : "es"}: show lineage`;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(event) => onOpen(event.currentTarget)}
      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-status-done/15 px-2 text-xs font-medium text-status-done tabular-nums outline-none hover:bg-status-done/25 focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11"
    >
      <GitForkIcon aria-hidden className="size-3.5" />
      {count}
    </button>
  );
}

/**
 * ▷ Build (W7.1): sends the draft in build mode, which switches the thread to Build. Waits while
 * any send is in flight. Reads the composer it sits in; nothing outside one, and nothing while the
 * thread's build is queued.
 */
export function BuildButton({ className }: { className?: string }) {
  const composer = useComposerActions();
  if (composer === null || composer.queued) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="lg"
      title="Send in build mode"
      className={cn("px-3 pointer-coarse:h-10", composer.building && "cursor-progress", className)}
      disabled={composer.sending}
      onClick={composer.build}
    >
      {composer.building ? <Spinner /> : <PlayIcon />}
      Build
    </Button>
  );
}

/** ⋯ Thread actions with the composer's ▷ Build, which a phone shows only here (spec, Responsive). */
export function ComposerThreadActionsMenu(
  props: Omit<ComponentProps<typeof ThreadActionsMenu>, "build">,
) {
  const composer = useComposerActions();
  return (
    <ThreadActionsMenu
      {...props}
      build={
        composer === null || composer.queued
          ? undefined
          : { onSelect: composer.build, disabled: composer.sending }
      }
    />
  );
}
