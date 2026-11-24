/**
 * FR-11a tag changes on one `canopy.threads` row: the user's edit, Accept and Dismiss of a
 * suggestion, and the agent's `suggest_tags`. Each takes the row and returns the fields to write;
 * the caller writes them inside its commit. Inputs are already normalised by the shared schemas.
 */
import type { SuggestTagsResult } from "@pi-canopy/shared/threads/agent-tools";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import {
  threadDismissedTags,
  threadSuggestedTags,
  threadTags,
} from "@pi-canopy/shared/threads/thread-fields";
import { MAX_TAGS_PER_THREAD } from "@pi-canopy/shared/threads/tags";

type TagFields = Pick<ThreadDoc, "tags" | "suggestedTags" | "dismissedTags">;

/** The user's edit replaces `tags`; a suggestion that became a user tag leaves `suggestedTags`. */
export function editTags(doc: TagFields, tags: readonly string[]): TagFields {
  const chosen = new Set(tags);
  return {
    tags: [...tags],
    suggestedTags: threadSuggestedTags(doc).filter((tag) => !chosen.has(tag)),
  };
}

export type TagChange =
  | { readonly kind: "changed"; readonly fields: TagFields }
  | { readonly kind: "unchanged" }
  | { readonly kind: "conflict"; readonly message: string };

/** Accept: move one suggestion to `tags`. A no-op when it is already a tag. */
export function acceptTag(doc: TagFields, tag: string): TagChange {
  const tags = threadTags(doc);
  if (tags.includes(tag)) return { kind: "unchanged" };
  const suggested = threadSuggestedTags(doc);
  if (!suggested.includes(tag)) {
    return { kind: "conflict", message: `"${tag}" is not a suggested tag` };
  }
  if (tags.length >= MAX_TAGS_PER_THREAD) {
    return {
      kind: "conflict",
      message: `A thread has at most ${MAX_TAGS_PER_THREAD} tags`,
    };
  }
  return {
    kind: "changed",
    fields: { tags: [...tags, tag], suggestedTags: suggested.filter((t) => t !== tag) },
  };
}

/** Dismiss: drop one suggestion and remember it, so `suggest_tags` skips it from now on. */
export function dismissTag(doc: TagFields, tag: string): TagChange {
  const dismissed = threadDismissedTags(doc);
  if (dismissed.includes(tag)) return { kind: "unchanged" };
  const suggested = threadSuggestedTags(doc);
  if (!suggested.includes(tag)) {
    return { kind: "conflict", message: `"${tag}" is not a suggested tag` };
  }
  return {
    kind: "changed",
    fields: {
      suggestedTags: suggested.filter((t) => t !== tag),
      dismissedTags: [...dismissed, tag],
    },
  };
}

/**
 * `suggest_tags`: add each tag to `suggestedTags` unless it is already a tag, already suggested,
 * or dismissed. Suggestions are capped at `MAX_TAGS_PER_THREAD` like tags; the rest are skipped.
 */
export function suggestTags(
  doc: TagFields,
  tags: readonly string[],
): { readonly fields: TagFields; readonly result: SuggestTagsResult } {
  const taken = new Set([...threadTags(doc), ...threadDismissedTags(doc)]);
  const suggested = [...threadSuggestedTags(doc)];
  const added: string[] = [];
  const skipped: string[] = [];
  for (const tag of tags) {
    if (taken.has(tag) || suggested.includes(tag) || suggested.length >= MAX_TAGS_PER_THREAD) {
      skipped.push(tag);
      continue;
    }
    suggested.push(tag);
    added.push(tag);
  }
  return {
    fields: { suggestedTags: suggested },
    result: { added, skipped, suggestedTags: suggested },
  };
}
