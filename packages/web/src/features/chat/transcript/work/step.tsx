import { cn } from "@/lib/utils";
import type { ComponentProps, ReactNode } from "react";

/**
 * One step of a turn's work (mockup F, flat rows): an icon in a fixed gutter and the step beside
 * it. No line joins the steps; a run of them reads as one block by sitting tight together.
 * Collapsible steps pass their root's props through `as`-free composition: a step's root is
 * whatever element the caller renders with `STEP_GRID`.
 */
export const STEP_GRID = "grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2.5";

/** The gutter cell: the icon centred on the step's first line (`min-h-7`). */
export function StepIcon({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span aria-hidden className="flex h-7 items-start justify-center pt-1">
      <span
        className={cn(
          "grid size-5 place-items-center text-muted-foreground [&_svg]:size-3.5",
          className,
        )}
      >
        {children}
      </span>
    </span>
  );
}

/** A plain step: the icon, then its content. No icon leaves the gutter empty. */
export function Step({
  icon,
  iconClassName,
  children,
  className,
  ...props
}: ComponentProps<"div"> & { icon?: ReactNode; iconClassName?: string }) {
  return (
    <div className={cn(STEP_GRID, className)} {...props}>
      {icon === undefined ? (
        <span aria-hidden />
      ) : (
        <StepIcon className={iconClassName}>{icon}</StepIcon>
      )}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/**
 * Where a list item sits in its turn's run of work. `start`: the run begins at this item;
 * otherwise it joins the item above. `end`: the run stops at this item; otherwise it runs on into
 * the item below. The item after a run's end gets its space back.
 */
export type RailEnds = { readonly start: boolean; readonly end: boolean };
