import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * A toolbar icon button's visible name, under the button on hover or keyboard focus. The button
 * keeps its own `aria-label`; the tooltip only repeats it for sighted users. `children` must be a
 * single element that forwards its ref and props (a `Button`, or a Radix trigger with `asChild`).
 */
export function ToolbarTooltip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip delayDuration={400}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
