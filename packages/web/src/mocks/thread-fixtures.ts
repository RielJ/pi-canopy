import type { DecisionCard } from "@pi-canopy/shared/contract/cards/cards";
import type { ComposerState } from "@pi-canopy/shared/contract/transcript/composer";
import type { ToolOutputTail } from "@pi-canopy/shared/contract/transcript/transcript-parts";
import type { TranscriptRow } from "@pi-canopy/shared/contract/transcript/transcript-rows";
import { assistantRow, idleComposer, userRow } from "./row-builder";

/**
 * What the mock sends a subscriber of one thread: the contract's `thread.snapshot` body (rows,
 * composer, cards, `more`) plus the output tails of running tools, which go out as
 * `thread.toolOutput` after the snapshot. Rows are contract rows, built with `./row-builder`.
 */
export type ThreadView = {
  readonly rows: readonly TranscriptRow[];
  readonly composer: ComposerState;
  /** True when older rows exist (the first row is then an `earlier` row). */
  readonly more: boolean;
  readonly cards: readonly DecisionCard[];
  readonly toolOutput: readonly ToolOutputTail[];
};

/** A user row. `seq` is its position; the key is `u<seq>`. */
export function userEntry(
  seq: number,
  text: string,
  images: readonly { data: string; mimeType: string }[] = [],
) {
  return userRow({ seq, text, images });
}

/** An assistant row; see `assistantRow` for the options. */
export function assistantEntry(
  seq: number,
  options: Omit<Parameters<typeof assistantRow>[0], "seq">,
) {
  return assistantRow({ seq, ...options });
}

/** A thread's snapshot from its rows (`entries`); `composer` defaults to an idle one. */
export function threadView({
  entries,
  composer = idleComposer(),
  more = false,
  cards = [],
  toolOutput = [],
}: {
  entries: readonly TranscriptRow[];
  composer?: ComposerState;
  more?: boolean;
  cards?: readonly DecisionCard[];
  toolOutput?: readonly ToolOutputTail[];
}): ThreadView {
  return { rows: entries, composer, more, cards, toolOutput };
}

/** A 1×1 transparent PNG, base64. */
export const TINY_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
