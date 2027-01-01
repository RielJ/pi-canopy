/**
 * Makes an image that is over the upload limit small enough to send. Pi scales each image to these
 * limits before the model reads it, so the agent sees no less than with the original file.
 */
const MAX_EDGE = 2000;
/** Pi sends an image on unchanged below 4.5 MiB of base64, which is 3.375 MiB of bytes. */
const TARGET_BYTES = 3.3 * 1024 * 1024;

/** PNG first: it keeps text sharp. A photo is too large as PNG, and JPEG suits it. */
const ENCODINGS = [
  { type: "image/png", quality: undefined },
  { type: "image/jpeg", quality: 0.92 },
  { type: "image/jpeg", quality: 0.8 },
  { type: "image/jpeg", quality: 0.6 },
] as const;

export type ShrunkImage = { readonly blob: Blob; readonly mimeType: "image/png" | "image/jpeg" };

function encode(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** Throws when the browser can't decode the image. An animated image keeps its first frame only. */
export async function shrinkImage(file: Blob): Promise<ShrunkImage> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("No canvas");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const { type, quality } of ENCODINGS) {
      if (type === "image/jpeg") {
        // JPEG has no transparency: without this, see-through parts turn black.
        context.globalCompositeOperation = "destination-over";
        context.fillStyle = "white";
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      const blob = await encode(canvas, type, quality);
      if (blob !== null && blob.size <= TARGET_BYTES) return { blob, mimeType: type };
    }
    throw new Error("Still too large");
  } finally {
    bitmap.close();
  }
}
