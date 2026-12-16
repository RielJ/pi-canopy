import { z } from "zod";

/** Epoch milliseconds. */
export const TsSchema = z.number();
export type Ts = z.infer<typeof TsSchema>;

/**
 * A stable id of one row or card. It stays the same across updates, so the web can upsert by it.
 * The server builds it from the harness's own id, prefixed by kind; the web never parses it.
 */
export const KeySchema = z.string().min(1);
export type Key = z.infer<typeof KeySchema>;

/** Sort order of transcript rows. Tail rows (live, queued, failure) sort after every saved row. */
export const SeqSchema = z.number();
export type Seq = z.infer<typeof SeqSchema>;

/** A thread's id, as the web sees it. Never parsed for a harness. */
export const ThreadIdSchema = z.string().min(1);
export type ThreadId = z.infer<typeof ThreadIdSchema>;

/** A tree's id: the id of its root HEAD thread. */
export const TreeIdSchema = z.string().min(1);
export type TreeId = z.infer<typeof TreeIdSchema>;

/** A project's id. */
export const ProjectIdSchema = z.string().min(1);
export type ProjectId = z.infer<typeof ProjectIdSchema>;

/** A thread's short display id, unique within its project (`#12`). */
export const ShortIdSchema = z.string().min(1);
export type ShortId = z.infer<typeof ShortIdSchema>;

/**
 * Thread tags. A tag is lowercase, 1 to 24 characters from `[a-z0-9-]`, and starts with a letter
 * or digit. A thread has at most 8 tags. Input goes through `TagInputSchema`, which normalises
 * before it validates; a tag the server sends parses with `TagSchema`.
 */
export const MAX_TAG_LENGTH = 24;
export const MAX_TAGS_PER_THREAD = 8;
export const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,23}$/;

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

/** A stored tag list: valid tags, unique, at most `MAX_TAGS_PER_THREAD`. */
export const TagListSchema = z
  .array(TagSchema)
  .max(MAX_TAGS_PER_THREAD)
  .refine((tags) => new Set(tags).size === tags.length, { message: "tags must be unique" });

/** A tag list from input: normalised, deduped in first-seen order, at most `MAX_TAGS_PER_THREAD`. */
export const TagListInputSchema = z
  .array(TagInputSchema)
  .transform((tags) => [...new Set(tags)])
  .pipe(z.array(TagSchema).max(MAX_TAGS_PER_THREAD));
