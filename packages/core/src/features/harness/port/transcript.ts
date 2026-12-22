import type { AssistantPart, UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import type { UsageView } from "@pi-canopy/shared/usage";
import type { NoticeKind, ReplyEnd } from "@pi-canopy/shared/transcript/transcript-rows";
import type { EntryKey } from "./ids";

/**
 * One entry of a session's transcript in canopy's common shape (TR-1/2). The harness's own session
 * file is the source; the adapter converts it on read. Anything the shape cannot express becomes a
 * `notice` with plain text. Tool results are joined into their `toolCall` part.
 *
 * `key` is stable: the same entry has the same key on every read and after a re-attach.
 */
export type TranscriptEntry =
  | {
      readonly kind: "user";
      readonly key: EntryKey;
      /** When the harness saved it, in ms since the epoch. Absent: the harness did not say. */
      readonly at?: number;
      readonly parts: readonly UserPart[];
    }
  | {
      readonly kind: "assistant";
      readonly key: EntryKey;
      readonly at?: number;
      readonly parts: readonly AssistantPart[];
      /**
       * From the start of the reply's turn to the moment the harness saved the reply, in ms. Shown on
       * a turn's last reply (F50). Absent: the harness did not say.
       */
      readonly elapsedMs?: number;
      /** This one model request's usage. Absent: the harness reports usage per turn, or not at all. */
      readonly usage?: UsageView;
      /** How the reply ended. Absent: `done`. */
      readonly end?: ReplyEnd;
      /** The model request's error text, with `end: "error"`. */
      readonly error?: string;
    }
  | {
      readonly kind: "notice";
      readonly key: EntryKey;
      readonly text: string;
      /** Which canopy notice it is. Absent: `compaction`, the only notice a harness writes today. */
      readonly notice?: NoticeKind;
    }
  /** Only when the harness reports usage (US-2). No entry means "not reported", never zero. */
  | { readonly kind: "usage"; readonly key: EntryKey; readonly usage: UsageView };

export type TranscriptEntryKind = TranscriptEntry["kind"];
