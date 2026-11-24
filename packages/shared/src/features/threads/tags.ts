import { z } from "zod";

/**
 * Thread tags (spec FR-11a). A tag is lowercase, 1 to 24 characters from `[a-z0-9-]`, and starts
 * with a letter or digit. A thread has at most 8 tags. User and agent input goes through
 * `TagInputSchema`, which normalises before it validates; stored tags parse with `TagSchema`.
 */

export const MAX_TAG_LENGTH = 24;
export const MAX_TAGS_PER_THREAD = 8;
export const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,23}$/;

/** A stored tag. Rejects anything not already normalised. */
export const TagSchema = z.string().regex(TAG_PATTERN, {
  message: `a tag is lowercase letters, digits and "-", starts with a letter or digit, at most ${MAX_TAG_LENGTH} characters`,
});
export type Tag = z.infer<typeof TagSchema>;

/** Trims, lowercases and maps each run of whitespace to one `-`. Does not validate. */
export function normalizeTag(input: string): string {
  return input.trim().toLowerCase().replace(/\s+/g, "-");
}

/** One tag from user or agent input: normalised, then validated. */
export const TagInputSchema = z.string().transform(normalizeTag).pipe(TagSchema);

/** Stored tags of one thread: valid, unique, at most `MAX_TAGS_PER_THREAD`. */
export const TagListSchema = z
  .array(TagSchema)
  .max(MAX_TAGS_PER_THREAD)
  .refine((tags) => new Set(tags).size === tags.length, { message: "tags must be unique" });

/**
 * A tag list from input: each tag normalised and validated, duplicates (after normalising)
 * dropped in first-seen order, then at most `MAX_TAGS_PER_THREAD`.
 */
export const TagListInputSchema = z
  .array(TagInputSchema)
  .transform((tags) => [...new Set(tags)])
  .pipe(z.array(TagSchema).max(MAX_TAGS_PER_THREAD));
