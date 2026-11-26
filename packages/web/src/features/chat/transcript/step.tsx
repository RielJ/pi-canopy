import { cn } from "@/lib/utils";
import type { ComponentProps, ReactNode } from "react";

/**
 * One step of a turn's work (mockup C, the timeline rail): an icon in a fixed gutter and the step
 * beside it. The icon sits on a disc in the page colour, so the rail drawn behind the gutter
 * (`RAIL_LINE`) stops at each icon. Collapsible steps pass their root's props through `as`-free
 * composition: a step's root is whatever element the caller renders with `STEP_GRID`.
 */
export const STEP_GRID = "grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2.5";

/** The gutter cell: the icon centred on the step's first line (`min-h-8`). */
export function StepIcon({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span aria-hidden className="flex h-8 items-start justify-center pt-1.5">
      <span
        className={cn(
          "grid size-5 place-items-center rounded-full bg-background text-muted-foreground [&_svg]:size-3.5",
          className,
        )}
      >
        {children}
      </span>
    </span>
  );
}

/** A plain step: the icon, then its content. */
export function Step({
  icon,
  iconClassName,
  children,
  className,
  ...props
}: ComponentProps<"div"> & { icon: ReactNode; iconClassName?: string }) {
  return (
    <div className={cn(STEP_GRID, className)} {...props}>
      <StepIcon className={iconClassName}>{icon}</StepIcon>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/**
 * Where a list item sits on its turn's rail. `start`: the rail begins at this item's first icon;
 * otherwise it joins the item above. `end`: the rail stops at this item's bottom; otherwise it
 * runs on into the item below.
 */
export type RailEnds = { readonly start: boolean; readonly end: boolean };

/**
 * The rail behind a run of steps, drawn as `before:` on a positioned box whose left edge is the
 * gutter's. `inset` is the box's top padding, so a starting rail begins at the first icon's centre.
 */
export function railLine(ends: RailEnds, inset: "item" | "none"): string {
  return cn(
    "relative before:pointer-events-none before:absolute before:left-[calc(0.625rem-0.5px)] before:w-px before:bg-border before:content-['']",
    inset === "item" && "before:left-[calc(1.625rem-0.5px)]",
    ends.start
      ? inset === "item"
        ? "before:top-[1.25rem]"
        : "before:top-4"
      : inset === "item"
        ? "before:top-0"
        : "before:-top-1",
    ends.end ? (inset === "item" ? "before:bottom-3" : "before:bottom-0") : "before:bottom-0",
  );
}
