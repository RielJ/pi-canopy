import { ListTreeIcon, NetworkIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { GraphViewMode } from "./search";

/**
 * Switches between the canvas and the list (W8, §8). It shows the view it switches to, and is a
 * toggle button: pressed while the list is showing.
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
    <Button
      type="button"
      variant="outline"
      size="icon-lg"
      aria-label="List view"
      aria-pressed={list}
      title={list ? "Show the graph" : "Show as a list"}
      // The `dark:` copies matter: the outline variant's `dark:bg-input/30` and `dark:border-input`
      // otherwise win, and pressed looks the same as unpressed.
      className={cn(
        "size-10 shrink-0 bg-card",
        "aria-pressed:border-primary/60 aria-pressed:bg-primary/15 aria-pressed:text-primary aria-pressed:hover:bg-primary/25",
        "dark:aria-pressed:border-primary/60 dark:aria-pressed:bg-primary/15 dark:aria-pressed:hover:bg-primary/25",
      )}
      onClick={() => onChange(list ? "graph" : "list")}
    >
      {list ? <NetworkIcon /> : <ListTreeIcon />}
    </Button>
  );
}
