import type { AssistantPart, UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import type { UsageView } from "@pi-canopy/shared/usage";
import type { EntryKey } from "./ids";

/**
 * One entry of a session's transcript in canopy's common shape (TR-1/2). The harness's own session
 * file is the source; the adapter converts it on read. Anything the shape cannot express becomes a
 * `notice` with plain text. Tool results are joined into their `toolCall` part.
 *
 * `key` is stable: the same entry has the same key on every read and after a re-attach.
 */
export type TranscriptEntry =
  | { readonly kind: "user"; readonly key: EntryKey; readonly parts: readonly UserPart[] }
  | { readonly kind: "assistant"; readonly key: EntryKey; readonly parts: readonly AssistantPart[] }
  | { readonly kind: "notice"; readonly key: EntryKey; readonly text: string }
  /** Only when the harness reports usage (US-2). No entry means "not reported", never zero. */
  | { readonly kind: "usage"; readonly key: EntryKey; readonly usage: UsageView };

export type TranscriptEntryKind = TranscriptEntry["kind"];
