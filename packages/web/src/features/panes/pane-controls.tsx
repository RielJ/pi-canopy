import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Columns2Icon, EllipsisIcon, Maximize2Icon, Minimize2Icon, XIcon } from "lucide-react";
import { use } from "react";
import { PaneContext } from "./pane";
import { arePaneKeysOn } from "./panes-storage";

const BUTTON = "hidden shrink-0 text-muted-foreground lg:inline-flex";

/**
 * A pane's own buttons, at the end of its header: Split while it is alone, ⋯ and Close beside
 * others, and the way back while it is zoomed. From lg up: a phone shows one pane (PA-7).
 */
export function PaneControls() {
  const pane = use(PaneContext);
  if (pane === null) return null;
  if (pane.close === undefined) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className={BUTTON}
        aria-label="Split: open another session beside this one"
        title="Split"
        onClick={pane.split}
      >
        <Columns2Icon />
      </Button>
    );
  }
  if (pane.isZoomed) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className={BUTTON}
        aria-label="Show all panes"
        title="Show all panes"
        onClick={pane.toggleZoom}
      >
        <Minimize2Icon />
      </Button>
    );
  }
  const hasKeys = arePaneKeysOn();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className={BUTTON}
            aria-label="Pane actions"
          >
            <EllipsisIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem disabled={pane.split === undefined} onSelect={pane.split}>
            <Columns2Icon />
            Split
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={pane.toggleZoom}>
            <Maximize2Icon />
            Zoom
            {hasKeys ? <DropdownMenuShortcut>Ctrl-a z</DropdownMenuShortcut> : null}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className={BUTTON}
        aria-label="Close pane"
        title="Close pane. The session goes on."
        onClick={pane.close}
      >
        <XIcon />
      </Button>
    </>
  );
}
