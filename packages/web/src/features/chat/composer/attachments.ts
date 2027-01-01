import {
  IMAGE_MIME_TYPES,
  ImageMimeTypeSchema,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_MESSAGE,
  type ImageAttachment,
} from "@pi-canopy/shared/threads/image-attachment";
import { shrinkImage } from "./shrink-image";

/** An image picked for the next message: what is sent, plus a preview and a name for the UI. */
export type Attachment = ImageAttachment & {
  readonly id: string;
  readonly name: string;
  readonly previewUrl: string;
};

/** What the picker and drop zone accept (the shared PNG/JPEG/GIF/WebP list). */
export const ACCEPTED_IMAGE_TYPES: Readonly<Record<string, string[]>> = Object.fromEntries(
  IMAGE_MIME_TYPES.map((type) => [type, []]),
);

const MIB = 1024 * 1024;

/** An image over `MAX_IMAGE_BYTES` is made smaller; decoding one over this could stall the page. */
export const MAX_SOURCE_BYTES = 50 * MIB;

/** Why a file was turned away, in words for the inline error. */
export function rejectionReason(file: Pick<File, "name" | "type" | "size">): string | undefined {
  if (!ImageMimeTypeSchema.safeParse(file.type).success) {
    return `${file.name} isn't a PNG, JPEG, GIF or WebP image.`;
  }
  if (file.size > MAX_SOURCE_BYTES) {
    const size = (file.size / MIB).toFixed(1);
    return `${file.name} is ${size} MB; images can be at most ${MAX_SOURCE_BYTES / MIB} MB.`;
  }
  return undefined;
}

/** The file's bytes as plain base64 (no `data:` prefix), as the server expects. */
async function readBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let start = 0; start < bytes.length; start += chunk) {
    binary += String.fromCharCode(...bytes.subarray(start, start + chunk));
  }
  return btoa(binary);
}

export type CheckResult = {
  /** The files that pass, cut to the room left in the message. */
  readonly accepted: File[];
  /** One sentence per rejected file, or one for the files over the per-message limit. */
  readonly errors: string[];
};

/**
 * Checks `files` against the shared limits: type, size, and count given `existing` already
 * attached. Synchronous, so a caller can reserve the room before the slow read.
 */
export function checkFiles(files: readonly File[], existing: number): CheckResult {
  const errors: string[] = [];
  const passed: File[] = [];
  for (const file of files) {
    const reason = rejectionReason(file);
    if (reason === undefined) passed.push(file);
    else errors.push(reason);
  }
  const room = Math.max(0, MAX_IMAGES_PER_MESSAGE - existing);
  if (passed.length > room) {
    errors.push(
      `A message can carry at most ${MAX_IMAGES_PER_MESSAGE} images; ${passed.length - room} not added.`,
    );
  }
  return { accepted: passed.slice(0, room), errors };
}

/**
 * Reads checked files, and makes those over the upload limit smaller. Never throws: a file that
 * can't be read becomes an error.
 */
export async function readFiles(
  files: readonly File[],
): Promise<{ added: Attachment[]; errors: string[] }> {
  const added: Attachment[] = [];
  const errors: string[] = [];
  for (const file of files) {
    try {
      const { blob, mimeType } =
        file.size > MAX_IMAGE_BYTES
          ? await shrinkImage(file)
          : { blob: file, mimeType: ImageMimeTypeSchema.parse(file.type) };
      const data = await readBase64(blob);
      added.push({
        id: crypto.randomUUID(),
        name: file.name,
        mimeType,
        data,
        previewUrl: `data:${mimeType};base64,${data}`,
      });
    } catch {
      errors.push(`${file.name} couldn't be read.`);
    }
  }
  return { added, errors };
}
