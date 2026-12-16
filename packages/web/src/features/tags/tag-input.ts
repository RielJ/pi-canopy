import {
  MAX_TAG_LENGTH,
  MAX_TAGS_PER_THREAD,
  normalizeTag,
  TagSchema,
} from "@pi-canopy/shared/contract/keys";

/** What adding typed text to a thread's tags would do (FR-11a). */
export type TagAdd =
  | { readonly kind: "empty" }
  | { readonly kind: "added"; readonly tag: string; readonly tags: readonly string[] }
  | { readonly kind: "duplicate"; readonly tag: string }
  | { readonly kind: "invalid"; readonly tag: string; readonly message: string }
  | { readonly kind: "full"; readonly message: string };

export const FULL_MESSAGE = `A thread has at most ${MAX_TAGS_PER_THREAD} tags. Remove one to add another.`;

/** Why `tag` (already normalised) is not a valid tag, or null when it is. */
function tagError(tag: string): string | null {
  if (TagSchema.safeParse(tag).success) return null;
  if (tag.length > MAX_TAG_LENGTH) return `A tag is at most ${MAX_TAG_LENGTH} characters.`;
  return `Use lowercase letters, digits and "-", starting with a letter or digit.`;
}

/** Normalises `input` with the shared `normalizeTag`, then checks it against `current`. */
export function addTag(current: readonly string[], input: string): TagAdd {
  const tag = normalizeTag(input);
  if (tag === "") return { kind: "empty" };
  if (current.includes(tag)) return { kind: "duplicate", tag };
  const message = tagError(tag);
  if (message !== null) return { kind: "invalid", tag, message };
  if (current.length >= MAX_TAGS_PER_THREAD) return { kind: "full", message: FULL_MESSAGE };
  return { kind: "added", tag, tags: [...current, tag] };
}

/**
 * Autocomplete for the tag input: existing tags not on the thread, those starting with the
 * normalised query first, then those containing it, each group sorted. At most `limit`.
 */
export function tagCompletions({
  query,
  existing,
  current,
  limit = 6,
}: {
  query: string;
  existing: readonly string[];
  current: readonly string[];
  limit?: number;
}): string[] {
  const q = normalizeTag(query);
  const candidates = [...new Set(existing)]
    .filter((tag) => !current.includes(tag) && tag !== q)
    .toSorted((a, b) => a.localeCompare(b));
  const starts = candidates.filter((tag) => tag.startsWith(q));
  const contains =
    q === "" ? [] : candidates.filter((tag) => !tag.startsWith(q) && tag.includes(q));
  return [...starts, ...contains].slice(0, limit);
}
