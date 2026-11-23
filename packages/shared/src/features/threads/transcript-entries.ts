import { z } from "zod";

/**
 * Transcript entry kinds pi-canopy writes into a thread itself, beside Durable's `pi.*` kinds. The
 * server writes them; the web renders them. Durable relays `kind` and `data` unchanged.
 */

/** A system notice in a thread's transcript (M4.2): no model message, `data` per cause. */
export const CANOPY_NOTICE_KIND = "canopy.notice";

/**
 * `merge_conflict`: a build could not start because merging a dependency's branch into the
 * thread's branch conflicted in `files` (FR-24, §12.4). `text` is a full sentence for the reader.
 */
export const CanopyNoticeDataSchema = z.discriminatedUnion("cause", [
  z.object({
    cause: z.literal("merge_conflict"),
    text: z.string(),
    dependency: z.string(),
    branch: z.string(),
    files: z.array(z.string()),
  }),
]);
export type CanopyNoticeData = z.infer<typeof CanopyNoticeDataSchema>;

/**
 * The parent's synthesis input when its fork group settles (W6.4). Durable places it as this kind
 * instead of `pi.user`; the model still sees the text as a user message. Before this marker the
 * entry was a plain `pi.user` whose text starts with `[Fork settled]`.
 */
export const SYNTHESIS_ENTRY_KIND = "canopy.synthesis";

export const SynthesisEntryDataSchema = z.object({ groupId: z.string() });
export type SynthesisEntryData = z.infer<typeof SynthesisEntryDataSchema>;
