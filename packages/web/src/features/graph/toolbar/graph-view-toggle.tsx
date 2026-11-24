import { ListTreeIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { GraphViewMode } from "../search";
import { ToolbarTooltip } from "./toolbar-tooltip";

/**
 * Switches between the canvas and the list (W8, §8). A toggle button with the list icon: pressed
 * while the list is showing. Pressed shows a dot under the icon as well as the tint, so the state
 * does not rest on colour alone.
 */
export function GraphViewToggle({
  view,
  onChange,
}: {
  view: GraphViewMode;
  onChange(view: GraphViewMode): void;
}) {
  const list = view === "list";
  return (
    <ToolbarTooltip label={list ? "Show the graph" : "Show as a list"}>
      <Button
        type="button"
        variant="outline"
        size="icon-lg"
        aria-label="List view"
        aria-pressed={list}
        // The `dark:` copies matter: the outline variant's `dark:bg-input/30` and `dark:border-input`
        // otherwise win, and pressed looks the same as unpressed.
        className={cn(
          "relative size-10 shrink-0 bg-card",
          "aria-pressed:border-primary/60 aria-pressed:bg-primary/15 aria-pressed:text-primary aria-pressed:hover:bg-primary/25",
          "dark:aria-pressed:border-primary/60 dark:aria-pressed:bg-primary/15 dark:aria-pressed:hover:bg-primary/25",
          "aria-pressed:after:absolute aria-pressed:after:bottom-1 aria-pressed:after:left-1/2 aria-pressed:after:size-1 aria-pressed:after:-translate-x-1/2 aria-pressed:after:rounded-full aria-pressed:after:bg-current",
        )}
        onClick={() => onChange(list ? "graph" : "list")}
      >
        <ListTreeIcon />
      </Button>
    </ToolbarTooltip>
  );
}
