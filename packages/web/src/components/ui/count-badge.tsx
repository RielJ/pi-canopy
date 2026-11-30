import { cn } from "@/lib/utils";

const TONE = {
  /** Work that waits on the user: amber, apart from the brand colour. */
  attention: "bg-status-attention text-status-attention-foreground",
  /** A count of the user's own choices, such as active filters. */
  primary: "bg-primary text-primary-foreground",
} as const;

/**
 * A count on a nav item or icon button: one size everywhere, capped at 99+, and nothing at zero.
 * Hidden from assistive tech, so the control's own label must carry the count.
 */
export function CountBadge({
  count,
  tone = "attention",
  className,
}: {
  count: number;
  tone?: keyof typeof TONE;
  className?: string;
}) {
  if (count <= 0) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-micro leading-none font-semibold tabular-nums",
        TONE[tone],
        className,
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}
