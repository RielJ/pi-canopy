import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Columns2Icon, EllipsisIcon, Maximize2Icon, Minimize2Icon, XIcon } from "lucide-react";
import { use, type ReactNode } from "react";
import { PaneContext, type Pane } from "./pane";
import { arePaneKeysOn } from "./panes-storage";

const BUTTON = "hidden shrink-0 text-muted-foreground lg:inline-flex";

/**
 * A pane's own buttons, at the end of its header: Split while it is alone, ⋯ and Close beside
 * others, and the way back while it is zoomed. From lg up: a phone shows one pane (PA-7).
 * `menuItems` are the content's own, first in ⋯, which then shows on every screen.
 */
export function PaneControls({
  menuItems,
  menuLabel = "Pane actions",
  onMenuCloseFocus,
}: {
  menuItems?: ReactNode;
  menuLabel?: string;
  onMenuCloseFocus?: (event: Event) => void;
}) {
  const pane = use(PaneContext);
  if (pane === null) return null;
  const isBeside = pane.close !== undefined && !pane.isZoomed;
  const hasKeys = arePaneKeysOn();
  return (
    <>
      {menuItems === undefined && !isBeside ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className={
                menuItems === undefined
                  ? BUTTON
                  : "shrink-0 text-muted-foreground pointer-coarse:size-11"
              }
              aria-label={menuLabel}
            >
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60" onCloseAutoFocus={onMenuCloseFocus}>
            {menuItems}
            {isBeside ? (
              <>
                {menuItems === undefined ? null : <DropdownMenuSeparator />}
                <DropdownMenuItem disabled={pane.split === undefined} onSelect={pane.split}>
                  <Columns2Icon />
                  Split
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={pane.toggleZoom}>
                  <Maximize2Icon />
                  Zoom
                  {hasKeys ? <DropdownMenuShortcut>Ctrl-a z</DropdownMenuShortcut> : null}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <PaneButton pane={pane} />
    </>
  );
}

/** The one thing to do with the pane: split it, show the others again, or close it. */
function PaneButton({ pane }: { pane: Pane }) {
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
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className={BUTTON}
      aria-label="Close pane"
      title="Close pane. What it shows goes on."
      onClick={pane.close}
    >
      <XIcon />
    </Button>
  );
}
