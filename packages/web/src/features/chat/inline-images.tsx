import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { ImagePart } from "./transcript-model";

function dataUrl(image: ImagePart): string {
  return `data:${image.mimeType};base64,${image.data}`;
}

/**
 * Images on a message (FR-34): thumbnails in the transcript; a click opens the image full size in
 * a dialog. `label` names the images for screen readers ("Image 1 from you").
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
          <li key={`${index}-${image.data.length}`}>
            <Dialog>
              <DialogTrigger
                className="block overflow-hidden rounded-lg border bg-muted outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                aria-label={`Open ${name.toLowerCase()} full size`}
              >
                <img
                  src={src}
                  alt={name}
                  className="size-24 object-cover sm:size-32"
                  loading="lazy"
                  decoding="async"
                />
              </DialogTrigger>
              <DialogContent className="max-h-[calc(100dvh-2rem)] w-auto max-w-[calc(100vw-2rem)] p-2 sm:max-w-[min(64rem,calc(100vw-2rem))]">
                <DialogTitle className="sr-only">{name}</DialogTitle>
                <img
                  src={src}
                  alt={name}
                  className="max-h-[calc(100dvh-3rem)] w-auto max-w-full rounded-md object-contain"
                />
              </DialogContent>
            </Dialog>
          </li>
        );
      })}
    </ul>
  );
}
