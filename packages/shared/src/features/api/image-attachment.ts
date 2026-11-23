import { z } from "zod";

/**
 * Image attachments on a user message. The shape matches pi-ai's `ImageContent` minus `type`:
 * `data` is plain base64 (no `data:` prefix). The web checks each image with
 * `validateImageAttachment` before upload, and the server checks again on receipt (the same
 * function runs inside `ImageAttachmentSchema`).
 *
 * These are upload limits, not provider limits. pi-ai's model catalog resizes images
 * to at most 2000×2000 px and 4,718,592 base64 bytes before they enter history, and pi-durable's
 * `fitImages` applies that. The server must fit images before submitting them.
 */

export const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export const ImageMimeTypeSchema = z.enum(IMAGE_MIME_TYPES);
export type ImageMimeType = z.infer<typeof ImageMimeTypeSchema>;

/** Max decoded size of one image: 5 MiB. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Max images in one message. */
export const MAX_IMAGES_PER_MESSAGE = 10;

/** Length of the base64 text that encodes `bytes` bytes, with padding. */
export function base64Length(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

/**
 * Max JSON body of `POST /threads/:id/messages`: every image at its max size as base64
 * (10 × 6,990,508 bytes) plus 2 MiB for text and JSON framing, rounded up to 72 MiB.
 * The server enforces it before parsing (for example with Hono's `bodyLimit`).
 */
export const MAX_SEND_MESSAGE_BODY_BYTES = 72 * 1024 * 1024;

/** Decoded byte count of a base64 string, from its length and padding. Does not check the alphabet. */
export function decodedBase64Bytes(data: string): number {
  let padding = 0;
  if (data.endsWith("==")) padding = 2;
  else if (data.endsWith("=")) padding = 1;
  return Math.floor((data.length * 3) / 4) - padding;
}

const Base64Schema = z.base64();

export type ImageAttachmentError =
  | { code: "unsupported_mime"; message: string }
  | { code: "invalid_base64"; message: string }
  | { code: "too_large"; message: string; bytes: number };

export type ImageAttachmentCheck =
  | { ok: true; mimeType: ImageMimeType; bytes: number }
  | { ok: false; error: ImageAttachmentError };

/**
 * Check one attachment: the mime type is allowed, `data` is plain base64, and it decodes to at
 * most `MAX_IMAGE_BYTES`. The size comes from the base64 length, so nothing is decoded.
 * The mime type is the declared one; pi-durable's `fitImage` reads the real type from the bytes.
 */
export function validateImageAttachment(input: {
  mimeType: string;
  data: string;
}): ImageAttachmentCheck {
  const mime = ImageMimeTypeSchema.safeParse(input.mimeType);
  if (!mime.success) {
    return {
      ok: false,
      error: {
        code: "unsupported_mime",
        message: `Unsupported image type "${input.mimeType}". Use PNG, JPEG, GIF, or WebP.`,
      },
    };
  }
  const bytes = decodedBase64Bytes(input.data);
  if (bytes > MAX_IMAGE_BYTES) {
    return {
      ok: false,
      error: {
        code: "too_large",
        message: `Image is ${bytes} bytes; the limit is ${MAX_IMAGE_BYTES} bytes (5 MiB).`,
        bytes,
      },
    };
  }
  if (input.data.length === 0 || !Base64Schema.safeParse(input.data).success) {
    return {
      ok: false,
      error: {
        code: "invalid_base64",
        message: "Image data must be non-empty base64 without a data: prefix.",
      },
    };
  }
  return { ok: true, mimeType: mime.data, bytes };
}

/** One image on a user message, `{ mimeType, data }`. */
export const ImageAttachmentSchema = z
  .object({ mimeType: ImageMimeTypeSchema, data: z.string() })
  .superRefine((image, ctx) => {
    const check = validateImageAttachment(image);
    if (!check.ok) {
      ctx.addIssue({ code: "custom", message: check.error.message, path: ["data"] });
    }
  });
export type ImageAttachment = z.infer<typeof ImageAttachmentSchema>;
