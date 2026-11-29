import { cn } from "@/lib/utils";

/**
 * A count on a nav item or icon button: one size everywhere, capped at 99+, and nothing at zero.
 * Hidden from assistive tech, so the control's own label must carry the count.
 */
export function CountBadge({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-micro leading-none font-semibold text-primary-foreground tabular-nums",
        className,
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}
