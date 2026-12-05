import { cn } from "@/lib/utils";
import type { TaskPriority } from "@pi-canopy/shared/tasks/task";
import { PRIORITY_LABELS } from "../tracker-list";

const BARS = { high: 3, medium: 2, low: 1 } as const satisfies Record<
  Exclude<TaskPriority, "urgent">,
  number
>;

/** "Priority: High" or "No priority": the icon's accessible name and tooltip (SP-14). */
export function priorityLabel(priority: TaskPriority | undefined): string {
  return priority === undefined ? "No priority" : `Priority: ${PRIORITY_LABELS[priority]}`;
}

/**
 * SP-14: Urgent is a filled red square with "!", High / Medium / Low are 3 / 2 / 1 filled signal
 * bars of three, unset is a dim dash. Shape carries the level, so color is never the only signal.
 */
export function PriorityGlyph({
  priority,
  className,
}: {
  priority: TaskPriority | undefined;
  className?: string;
}) {
  const box = cn("size-4 shrink-0", className);
  if (priority === undefined)
    return (
      <svg aria-hidden viewBox="0 0 16 16" className={cn(box, "text-muted-foreground/50")}>
        <rect x="4" y="7.25" width="8" height="1.5" rx="0.75" fill="currentColor" />
      </svg>
    );
  if (priority === "urgent")
    return (
      <svg aria-hidden viewBox="0 0 16 16" className={cn(box, "text-red-600 dark:text-red-500")}>
        <rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="currentColor" />
        <rect x="7.1" y="4" width="1.8" height="5" rx="0.9" fill="white" />
        <circle cx="8" cy="11.25" r="1.1" fill="white" />
      </svg>
    );
  const filled = BARS[priority];
  return (
    <svg aria-hidden viewBox="0 0 16 16" className={cn(box, "text-foreground/80")}>
      {[0, 1, 2].map((i) => (
        <rect
          key={i}
          x={2 + i * 4.5}
          y={10 - i * 3.5}
          width="3"
          height={4 + i * 3.5}
          rx="1"
          fill="currentColor"
          opacity={i < filled ? 1 : 0.25}
        />
      ))}
    </svg>
  );
}
