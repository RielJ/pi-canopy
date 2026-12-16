import { cn } from "@/lib/utils";
import type { TaskPriority } from "@pi-canopy/shared/contract/tasks/task";
import { PRIORITY_LABELS } from "../tracker-list";

/** "Priority: High" or "No priority": the chip's accessible name (SP-14). */
export function priorityLabel(priority: TaskPriority | undefined): string {
  return priority === undefined ? "No priority" : `Priority: ${PRIORITY_LABELS[priority]}`;
}

/**
 * SP-14: the chip's colors. Urgent is solid red; High orange, Medium amber and Low grey are tints.
 * The chip always carries its label, so color is never the only signal.
 */
const CHIP_COLORS = {
  urgent: "bg-red-600 text-white dark:bg-red-500",
  high: "bg-orange-500/15 text-orange-800 dark:bg-orange-400/15 dark:text-orange-200",
  medium: "bg-amber-400/25 text-amber-900 dark:bg-amber-400/15 dark:text-amber-200",
  low: "bg-muted text-muted-foreground",
} as const satisfies Record<TaskPriority, string>;

/** The same hues as a dot, for menus and pickers that print the label beside it. */
const DOT_COLORS = {
  urgent: "bg-red-600 dark:bg-red-500",
  high: "bg-orange-500",
  medium: "bg-amber-400",
  low: "bg-muted-foreground/50",
} as const satisfies Record<TaskPriority, string>;

/**
 * The chip's shape and colors. `rounded-md` and no `#` tell it apart from the round tag pills. The
 * card renders it on a button; {@link PriorityChip} renders it as plain text.
 */
export function priorityChipClassName(priority: TaskPriority): string {
  return cn(
    "inline-flex shrink-0 items-center rounded-md px-1.5 py-px text-xs leading-4 font-medium",
    CHIP_COLORS[priority],
  );
}

export function PriorityChip({
  priority,
  className,
}: {
  priority: TaskPriority;
  className?: string;
}) {
  return (
    <span className={cn(priorityChipClassName(priority), className)}>
      {PRIORITY_LABELS[priority]}
    </span>
  );
}

/** A colored dot beside a priority label; unset is a hollow ring. Decorative: the label speaks. */
export function PriorityDot({ priority }: { priority: TaskPriority | undefined }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-2 shrink-0 rounded-full",
        priority === undefined ? "border border-muted-foreground/50" : DOT_COLORS[priority],
      )}
    />
  );
}
