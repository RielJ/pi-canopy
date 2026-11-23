import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DownloadIcon } from "lucide-react";
import { CopyButton } from "./copy-button";

const EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/avif": "avif",
  "image/bmp": "bmp",
};

/** `image-<n>.<ext>` with the extension from the MIME type (png when unknown). */
export function imageFilename({ mimeType, index }: { mimeType: string; index: number }): string {
  const ext = Object.hasOwn(EXTENSION_BY_MIME, mimeType) ? EXTENSION_BY_MIME[mimeType] : "png";
  return `image-${index}.${ext}`;
}

/** Whether this browser can put an image on the clipboard (`ClipboardItem` and `clipboard.write`). */
export function canCopyImages(): boolean {
  return "ClipboardItem" in window && "clipboard" in navigator && "write" in navigator.clipboard;
}

async function fetchBlob(src: string): Promise<Blob> {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`Could not read the image (${response.status})`);
  return response.blob();
}

/** The image as a PNG blob: as is when it already is one, else drawn through a canvas. */
async function pngBlob(src: string): Promise<Blob> {
  const blob = await fetchBlob(src);
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise((resolve, reject) => {
    canvas.toBlob((png) =>
      png === null ? reject(new Error("PNG encoding failed")) : resolve(png),
    );
  });
}

/**
 * Copies the image as PNG. `clipboard.write` runs inside the click with a promised blob, which
 * Safari needs to keep the user activation.
 */
export function copyImage(src: string): Promise<void> {
  return navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob(src) })]);
}

/** Image sources the fallback link may point at: data URLs and http(s), never `javascript:`. */
function isSafeImageUrl(src: string): boolean {
  try {
    return ["data:", "http:", "https:", "blob:"].includes(
      new URL(src, window.location.href).protocol,
    );
  } catch {
    return false;
  }
}

function clickLink({ href, download }: { href: string; download: string }) {
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = download;
  anchor.rel = "noopener";
  anchor.click();
}

/**
 * Saves the image as `image-<n>.<ext>`. When it cannot be read (a cross-origin image without CORS),
 * a plain download link to it is the fallback; the browser may then show it instead.
 */
export async function downloadImage({
  src,
  mimeType,
  index,
}: {
  src: string;
  mimeType?: string;
  index: number;
}): Promise<void> {
  let blob: Blob;
  try {
    blob = await fetchBlob(src);
  } catch {
    if (isSafeImageUrl(src)) {
      clickLink({ href: src, download: imageFilename({ mimeType: mimeType ?? "", index }) });
    }
    return;
  }
  const url = URL.createObjectURL(blob);
  clickLink({ href: url, download: imageFilename({ mimeType: mimeType ?? blob.type, index }) });
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Copy image (hidden where the browser cannot) and Download, for a thumbnail overlay or a viewer
 * header. `index` is 1-based and names the download.
 */
export function ImageActions({
  src,
  mimeType,
  index,
  className,
}: {
  src: string;
  mimeType?: string;
  index: number;
  className?: string;
}) {
  return (
    <span className={cn("flex items-center gap-0.5", className)}>
      {canCopyImages() && <CopyButton label="Copy image" copy={() => copyImage(src)} />}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Download image"
        title="Download image"
        className="text-muted-foreground hover:text-foreground"
        onClick={() => void downloadImage({ src, mimeType, index })}
      >
        <DownloadIcon aria-hidden />
      </Button>
    </span>
  );
}
