/**
 * Tag changes on one thread: the user's edit, Accept and Dismiss of a suggestion, and the agent's
 * `suggest_tags`. Each takes the record and returns the fields to write.
 */
import { MAX_TAGS_PER_THREAD, type Tag } from "@pi-canopy/shared/keys";
import type { ThreadRecord } from "../records/thread-records";

type TagFields = Pick<ThreadRecord, "tags" | "suggestedTags" | "dismissedTags">;

export type TagChange =
  | { readonly kind: "changed"; readonly fields: Partial<TagFields> }
  | { readonly kind: "unchanged" }
  | { readonly kind: "conflict"; readonly message: string };

const notSuggested = (tag: Tag): TagChange => ({
  kind: "conflict",
  message: `"${tag}" is not a suggested tag.`,
});

/** Replaces the user's tags. A suggestion that became one is no longer suggested. */
export function editTags(thread: TagFields, tags: readonly Tag[]): Partial<TagFields> {
  return { tags, suggestedTags: thread.suggestedTags.filter((tag) => !tags.includes(tag)) };
}

export function acceptTag({ tags, suggestedTags }: TagFields, tag: Tag): TagChange {
  if (tags.includes(tag)) return { kind: "unchanged" };
  if (!suggestedTags.includes(tag)) return notSuggested(tag);
  if (tags.length >= MAX_TAGS_PER_THREAD) {
    return { kind: "conflict", message: `A thread has at most ${MAX_TAGS_PER_THREAD} tags.` };
  }
  return {
    kind: "changed",
    fields: {
      tags: [...tags, tag],
      suggestedTags: suggestedTags.filter((other) => other !== tag),
    },
  };
}

/** Remembers the tag, so `suggest_tags` skips it from now on. */
export function dismissTag({ suggestedTags, dismissedTags }: TagFields, tag: Tag): TagChange {
  if (!suggestedTags.includes(tag)) {
    return dismissedTags.includes(tag) ? { kind: "unchanged" } : notSuggested(tag);
  }
  return {
    kind: "changed",
    fields: {
      suggestedTags: suggestedTags.filter((other) => other !== tag),
      dismissedTags: [...new Set([...dismissedTags, tag])],
    },
  };
}

/** Skips a tag the thread has, one already suggested, a dismissed one, and what is over the limit. */
export function suggestTags(
  { tags, suggestedTags, dismissedTags }: TagFields,
  proposed: readonly Tag[],
): { readonly added: Tag[]; readonly skipped: Tag[]; readonly suggestedTags: Tag[] } {
  const known = new Set([...tags, ...suggestedTags, ...dismissedTags]);
  const room = Math.max(0, MAX_TAGS_PER_THREAD - suggestedTags.length);
  const added = proposed.filter((tag) => !known.has(tag)).slice(0, room);
  return {
    added,
    skipped: proposed.filter((tag) => !added.includes(tag)),
    suggestedTags: [...suggestedTags, ...added],
  };
}
