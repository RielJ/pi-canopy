import type { z } from "zod";
import { ThreadDocSchema, type ThreadDoc } from "./thread-doc";

/** Field schemas reused by the API and sync contracts, taken from `ThreadDoc` so they cannot drift. */
export const ThreadKindSchema = ThreadDocSchema.shape.kind;
export type ThreadKind = z.infer<typeof ThreadKindSchema>;

export const ThreadModeSchema = ThreadDocSchema.shape.mode;
export type ThreadMode = z.infer<typeof ThreadModeSchema>;

export const ThreadLifecycleSchema = ThreadDocSchema.shape.lifecycle;
export type ThreadLifecycle = z.infer<typeof ThreadLifecycleSchema>;

/** Read-side defaults for fields absent on rows written before W11 (FR-11a, FR-12a). */
export function threadTags(doc: Pick<ThreadDoc, "tags">): readonly string[] {
  return doc.tags ?? [];
}
export function threadSuggestedTags(doc: Pick<ThreadDoc, "suggestedTags">): readonly string[] {
  return doc.suggestedTags ?? [];
}
export function threadDismissedTags(doc: Pick<ThreadDoc, "dismissedTags">): readonly string[] {
  return doc.dismissedTags ?? [];
}
export function threadAutoStart(doc: Pick<ThreadDoc, "autoStart">): boolean {
  return doc.autoStart ?? false;
}

export const RepoSchema = ThreadDocSchema.shape.repo.unwrap();
export type Repo = z.infer<typeof RepoSchema>;
