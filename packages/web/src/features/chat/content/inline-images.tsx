import { ImageActions } from "@/features/files/image-actions";
import { ImageZoom } from "@/features/files/image-zoom";
import type { ImagePart } from "@pi-canopy/shared/contract/transcript/transcript-parts";

function dataUrl(image: ImagePart): string {
  return `data:${image.mimeType};base64,${image.data}`;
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
            <ImageZoom
              src={src}
              name={name}
              mimeType={image.mimeType}
              index={index + 1}
              triggerClassName="block overflow-hidden rounded-lg border bg-muted outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <img
                src={src}
                alt={name}
                className="h-24 w-auto max-w-48 min-w-12 object-cover sm:h-32 sm:max-w-64"
                loading="lazy"
                decoding="async"
              />
            </ImageZoom>
            <ImageActions
              src={src}
              mimeType={image.mimeType}
              index={index + 1}
              className="absolute top-1 right-1 rounded-md bg-background/85 opacity-0 shadow-sm transition-opacity duration-150 group-focus-within/image:opacity-100 pointer-coarse:hidden pointer-fine:group-hover/image:opacity-100"
            />
          </li>
        );
      })}
    </ul>
  );
}
