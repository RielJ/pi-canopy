import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { ReactNode } from "react";
import { ImageActions } from "./image-actions";

/**
 * Opening the full-size view focuses the view itself, not its first button, so Copy image shows
 * no focus ring until the user presses Tab. Escape and the focus trap still work.
 */
function focusDialogItself(event: Event) {
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
}

/**
 * An image that opens full size in a dialog when clicked (FR-34). `children` is what the user
 * clicks, usually a thumbnail; `name` titles the dialog and labels the button ("Open image 1 from
 * you full size"). The full-size view always shows Copy image and Download (W10 item 8).
 */
export function ImageZoom({
  src,
  name,
  mimeType,
  index,
  triggerClassName,
  children,
}: {
  src: string;
  name: string;
  /** For the downloaded file's extension. */
  mimeType?: string;
  /** The image's position among its siblings, for the downloaded file's name. */
  index: number;
  triggerClassName?: string;
  children: ReactNode;
}) {
  return (
    <Dialog>
      <DialogTrigger
        className={triggerClassName}
        aria-label={`Open ${name.toLowerCase()} full size`}
      >
        {children}
      </DialogTrigger>
      {/* Top padding keeps the close button off the image; the image fills the viewer. */}
      <DialogContent
        onOpenAutoFocus={focusDialogItself}
        className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-[calc(100vw-2rem)] gap-0 p-2 pt-11 sm:w-auto sm:max-w-[min(64rem,calc(100vw-2rem))]"
      >
        <DialogTitle className="absolute top-3.5 left-4 max-w-[calc(100%-8rem)] truncate text-xs font-normal text-muted-foreground">
          {name}
        </DialogTitle>
        <ImageActions
          src={src}
          mimeType={mimeType}
          index={index}
          className="absolute top-2 right-11"
        />
        <img
          src={src}
          alt={name}
          className="max-h-[calc(100dvh-5rem)] w-[min(64rem,calc(100vw-3rem))] rounded-md bg-muted object-contain"
        />
      </DialogContent>
    </Dialog>
  );
}
