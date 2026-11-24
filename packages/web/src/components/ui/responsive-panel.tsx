import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { PHONE_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";
import { XIcon } from "lucide-react";
import { useCallback, useId, useRef, useState, type ReactNode } from "react";

/** The first enabled field a panel focuses on open. */
const FIRST_FIELD =
  'input:not([type="hidden"]):not(:disabled), textarea:not(:disabled), select:not(:disabled)';

/**
 * Opening focuses the panel's first field, or the panel itself. Radix's default focuses the first
 * tabbable element, which can be a destructive control such as a tag's remove button.
 */
function onOpenAutoFocus(event: Event) {
  event.preventDefault();
  const content = event.target;
  if (!(content instanceof HTMLElement)) return;
  (content.querySelector<HTMLElement>(FIRST_FIELD) ?? content).focus();
}

/** Open state for a {@link ResponsivePanel}, plus the control that gets focus back on close. */
export type PanelState = {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  /** Opens the panel; `returnTo` (the control that opened it) gets focus back on close. */
  readonly openFrom: (returnTo: HTMLElement | null) => void;
  readonly returnTo: { readonly current: HTMLElement | null };
};

export function usePanelState(): PanelState {
  const [open, setOpen] = useState(false);
  const returnTo = useRef<HTMLElement | null>(null);
  const openFrom = useCallback((target: HTMLElement | null) => {
    returnTo.current = target;
    setOpen(true);
  }, []);
  return { open, setOpen, openFrom, returnTo };
}

/**
 * A titled panel that fits the screen: on a phone a bottom sheet; on a wider screen a popover over
 * `anchor` when one is given, else a centred dialog. `anchor="trigger"` anchors the popover to
 * the control that opened it (`panel.returnTo`), falling back to the dialog without one. Every form
 * traps focus and closes on Esc. Opening focuses the first field, or the panel when it has none;
 * closing returns focus to the control that opened it.
 */
export function ResponsivePanel({
  panel,
  title,
  description,
  anchor,
  className,
  children,
}: {
  panel: Pick<PanelState, "open" | "setOpen" | "returnTo">;
  title: string;
  /** Read by screen readers; shown only in the dialog form. */
  description: string;
  /** The popover's anchor, rendered in place; or `"trigger"`, the control that opened it. */
  anchor?: ReactNode | "trigger";
  className?: string;
  children: ReactNode;
}) {
  const phone = useMediaQuery(PHONE_QUERY);
  const titleId = useId();
  const descriptionId = useId();
  const { open, setOpen: onOpenChange } = panel;
  const onCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    panel.returnTo.current?.focus();
  };
  const body = <div className={cn("flex flex-col gap-4", className)}>{children}</div>;
  // Read on render: the panel opens through a state change, after `returnTo` is set.
  const trigger = anchor === "trigger" ? panel.returnTo.current : null;
  const asPopover = anchor !== undefined && (anchor !== "trigger" || trigger !== null);
  return (
    <>
      {asPopover ? (
        <Popover open={open && !phone} onOpenChange={onOpenChange} modal>
          {anchor === "trigger" ? (
            <PopoverAnchor virtualRef={{ current: trigger ?? document.body }} />
          ) : (
            <PopoverAnchor asChild>
              <span className="inline-flex min-h-8 shrink-0 items-center">{anchor}</span>
            </PopoverAnchor>
          )}
          <PopoverContent
            side="top"
            align="start"
            sideOffset={8}
            role="dialog"
            aria-labelledby={titleId}
            aria-describedby={descriptionId}
            onOpenAutoFocus={onOpenAutoFocus}
            onCloseAutoFocus={onCloseAutoFocus}
            className="max-h-[min(40rem,calc(100dvh-8rem))] w-[min(28rem,calc(100vw-2rem))] gap-4 overflow-y-auto overscroll-contain p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id={titleId} className="font-semibold">
                {title}
              </h2>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Close"
                className="-mr-1.5 text-muted-foreground"
                onClick={() => onOpenChange(false)}
              >
                <XIcon />
              </Button>
            </div>
            <p id={descriptionId} className="sr-only">
              {description}
            </p>
            {body}
          </PopoverContent>
        </Popover>
      ) : (
        <Dialog open={open && !phone} onOpenChange={onOpenChange}>
          <DialogContent
            onOpenAutoFocus={onOpenAutoFocus}
            onCloseAutoFocus={onCloseAutoFocus}
            className="gap-4 sm:max-w-lg"
          >
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription className="sr-only">{description}</DialogDescription>
            </DialogHeader>
            {body}
          </DialogContent>
        </Dialog>
      )}
      <Sheet open={open && phone} onOpenChange={onOpenChange}>
        <SheetContent
          side="bottom"
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={onCloseAutoFocus}
          className="max-h-[85dvh] gap-0 overflow-y-auto overscroll-contain rounded-t-xl pb-[env(safe-area-inset-bottom,0px)] [&_[data-slot=sheet-close]]:size-11"
        >
          <SheetHeader className="pr-14">
            <SheetTitle>{title}</SheetTitle>
            <SheetDescription className="sr-only">{description}</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-4">{body}</div>
        </SheetContent>
      </Sheet>
    </>
  );
}
