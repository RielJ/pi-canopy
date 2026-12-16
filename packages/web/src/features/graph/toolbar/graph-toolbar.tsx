import type { TreeSummary } from "@pi-canopy/shared/contract/tree/tree";
import { PlantIcon } from "@/lib/icons/canopy-icons";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { FeatureRootButton } from "@/features/feature-roots/feature-root-button";
import { NewRootDialog } from "./new-root-dialog";
import { ToolbarTooltip } from "./toolbar-tooltip";

/** The select's value for the all-roots graph (Radix reserves the empty string). */
const ALL_ROOTS_ITEM = "\u0000all";

function allRootsLabel(roots: readonly TreeSummary[] | undefined): string {
  return roots === undefined ? "All roots" : `All roots (${roots.length})`;
}

function threadCountLabel(count: number): string {
  return count === 1 ? "1 thread" : `${count} threads`;
}

/**
 * The bar above the graph (W8, W1): the root select (as wide as its label on a wide screen, the
 * free width on a phone), then the view and filter controls (`children`) and **+** for a new root
 * at the end of the row.
 */
export function GraphToolbar({
  rootId,
  roots,
  currentRootTitle,
  rootMissing = false,
  onSelectRoot,
  onRootCreated,
  creating: creatingProp,
  onCreatingChange,
  rootSelect = "fit",
  children,
}: {
  rootId: string | undefined;
  /** `GET /roots`; undefined while loading. */
  roots: readonly TreeSummary[] | undefined;
  /** The open root's title when `roots` does not list it (still loading, or a root not in the list). */
  currentRootTitle: string | undefined;
  /** The roots and the graph have both loaded, and neither has `rootId`: a stale or mistyped link. */
  rootMissing?: boolean;
  onSelectRoot(rootId: string | undefined): void;
  /**
   * Called with the new root's id. Leave it out to hide **Plant a root**, where the page has its own
   * create button (Chats' **New chat**).
   */
  onRootCreated?: (rootId: string) => void;
  /** The new-root dialog's open state, when the page also opens it (the empty graph). */
  creating?: boolean;
  onCreatingChange?: (open: boolean) => void;
  /** `fit` caps the root select beside the graph's controls; `fill` gives it the whole row (Chats). */
  rootSelect?: "fit" | "fill";
  children?: ReactNode;
}) {
  const [creatingState, setCreatingState] = useState(false);
  const creating = creatingProp ?? creatingState;
  const setCreating = (open: boolean) => {
    setCreatingState(open);
    onCreatingChange?.(open);
  };
  const listed = rootId === undefined || (roots?.some((root) => root.id === rootId) ?? false);
  const current = roots?.find((root) => root.id === rootId);
  const triggerLabel =
    rootId === undefined
      ? allRootsLabel(roots)
      : (current?.title ?? currentRootTitle ?? (rootMissing ? "Root not found" : "Loading root…"));

  return (
    <div className="flex min-w-0 items-center gap-2">
      <Select
        value={rootId ?? ALL_ROOTS_ITEM}
        onValueChange={(value) => onSelectRoot(value === ALL_ROOTS_ITEM ? undefined : value)}
      >
        <SelectTrigger
          aria-label="Root"
          className={cn(
            "h-10! min-w-0 flex-1 bg-card font-medium *:data-[slot=select-value]:block! *:data-[slot=select-value]:truncate",
            rootSelect === "fit" && "sm:max-w-md sm:flex-initial",
          )}
        >
          <SelectValue>
            <span dir="auto">{triggerLabel}</span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent
          position="popper"
          className="w-max max-w-[min(28rem,calc(100vw-1.5rem))] min-w-(--radix-select-trigger-width)"
        >
          <SelectItem value={ALL_ROOTS_ITEM} textValue="All roots">
            {allRootsLabel(roots)}
          </SelectItem>
          {roots !== undefined && roots.length > 0 ? <SelectSeparator /> : null}
          {roots?.map((root) => (
            <SelectItem
              key={root.id}
              value={root.id}
              textValue={root.title}
              className="*:[span]:last:min-w-0 *:[span]:last:flex-1"
            >
              <span dir="auto" className="min-w-0 flex-1 truncate text-start" title={root.title}>
                {root.title}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                <span aria-hidden>{root.threadCount}</span>
                <span className="sr-only">, {threadCountLabel(root.threadCount)}</span>
              </span>
            </SelectItem>
          ))}
          {listed || rootId === undefined ? null : (
            <SelectItem value={rootId} textValue={triggerLabel}>
              <span dir="auto" className="min-w-0 flex-1 truncate text-start">
                {triggerLabel}
              </span>
            </SelectItem>
          )}
        </SelectContent>
      </Select>
      <FeatureRootButton root={current} />
      <div className="ms-auto flex shrink-0 items-center gap-2">
        {children}
        {onRootCreated === undefined ? null : (
          <ToolbarTooltip label="Plant a root">
            <Button
              type="button"
              size="icon-lg"
              aria-label="Plant a root"
              className="size-10 rounded-full"
              onClick={() => setCreating(true)}
            >
              <PlantIcon />
            </Button>
          </ToolbarTooltip>
        )}
      </div>
      {onRootCreated === undefined ? null : (
        <NewRootDialog
          open={creating}
          onOpenChange={setCreating}
          onCreated={({ tree }) => onRootCreated(tree.id)}
        />
      )}
    </div>
  );
}
