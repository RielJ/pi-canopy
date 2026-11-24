import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ImageActions } from "@/features/files/image-actions";
import type { ImagePart } from "../transcript/transcript-model";

function dataUrl(image: ImagePart): string {
  return `data:${image.mimeType};base64,${image.data}`;
}

/**
 * Opening the full-size view focuses the view itself, not its first button, so Copy image shows
 * no focus ring until the user presses Tab. Escape and the focus trap still work.
 */
function focusDialogItself(event: Event) {
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
}

/**
 * Images on a message (FR-34): thumbnails in the transcript; a click opens the image full size in
 * a dialog. `label` names the images for screen readers ("Image 1 from you"). Copy image and
 * Download (W10 item 8) sit on the thumbnail on hover or focus with a fine pointer, and always in
 * the full-size view.
 */
export function InlineImages({ images, label }: { images: readonly ImagePart[]; label: string }) {
  if (images.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2" aria-label={`${label} images`}>
      {images.map((image, index) => {
        const src = dataUrl(image);
        const name = `Image ${index + 1} ${label}`;
        return (
          // A message's images never reorder, so position (plus size) is a stable key.
          <li key={`${index}-${image.data.length}`} className="group/image relative">
            <Dialog>
              <DialogTrigger
                className="block overflow-hidden rounded-lg border bg-muted outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                aria-label={`Open ${name.toLowerCase()} full size`}
              >
                <img
                  src={src}
                  alt={name}
                  className="h-24 w-auto max-w-48 min-w-12 object-cover sm:h-32 sm:max-w-64"
                  loading="lazy"
                  decoding="async"
                />
              </DialogTrigger>
              <ImageActions
                src={src}
                mimeType={image.mimeType}
                index={index + 1}
                className="absolute top-1 right-1 rounded-md bg-background/85 opacity-0 shadow-sm transition-opacity duration-150 group-focus-within/image:opacity-100 pointer-coarse:hidden pointer-fine:group-hover/image:opacity-100"
              />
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
                  mimeType={image.mimeType}
                  index={index + 1}
                  className="absolute top-2 right-11"
                />
                <img
                  src={src}
                  alt={name}
                  className="max-h-[calc(100dvh-5rem)] w-[min(64rem,calc(100vw-3rem))] rounded-md bg-muted object-contain"
                />
              </DialogContent>
            </Dialog>
          </li>
        );
      })}
    </ul>
  );
}
