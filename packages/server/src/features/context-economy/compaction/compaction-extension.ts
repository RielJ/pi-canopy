/**
 * M3 pi-vcc compaction: a `beforeCompact` hook that answers automatic compactions (threshold or
 * overflow) with an extractive pi-vcc summary, so they make no model call. A manual compaction (the
 * Summarize button) returns nothing and Durable's LLM summarizer runs. So does a summary that fails
 * or comes out empty.
 *
 * Install it after the pi extensions: the first `beforeCompact` decision wins, so an adapted pi
 * extension that summarizes or cancels keeps priority, and one that only observes still runs first.
 */
import {
  CompactionTask,
  type CompactionReason,
  defineExtension,
  type Extension,
  hook,
} from "@earendil-works/pi-durable";
import { type AuthoredMessage, summarizedAuthored } from "./user-words";
import { vccInput, type VccEntry } from "./vcc-input";
import { vccSummary } from "./vcc-summary";

export const VCC_COMPACTION_EXTENSION = "context-economy-compaction";

/** `vcc`: pi-vcc answers automatic compactions. `llm`: Durable's LLM summarizer answers all. */
export type CompactionMode = "vcc" | "llm";

export type VccCompactionLog = (input: {
  readonly conversationId: number;
  readonly reason: CompactionReason;
  readonly entries: number;
  readonly summaryChars?: number;
  readonly error?: unknown;
}) => void;

/** `PI_CANOPY_COMPACTION=llm` turns pi-vcc off; anything else (or unset) keeps it on. */
export function compactionModeFromEnv(env: NodeJS.ProcessEnv = process.env): CompactionMode {
  return env["PI_CANOPY_COMPACTION"]?.trim().toLowerCase() === "llm" ? "llm" : "vcc";
}

/** The summary for one compaction, or `undefined` to leave it to the LLM summarizer. */
export function vccDecision(input: {
  readonly reason: CompactionReason;
  readonly entries: readonly VccEntry[];
  /** The authored messages before the first kept entry, for the user-words block. */
  readonly authored?: readonly AuthoredMessage[];
  /** How many chars of the latest authored messages the block quotes verbatim. */
  readonly recentCharsMax?: number;
}): { readonly summary: string } | undefined {
  if (input.reason === "manual") return undefined;
  const summary = vccSummary(vccInput(input.entries), {
    authored: input.authored ?? [],
    recentCharsMax: input.recentCharsMax,
  });
  return summary.trim() === "" ? undefined : { summary };
}

export function createVccCompactionExtension(
  options: {
    readonly log?: VccCompactionLog;
    /** Verbatim budget of the user's latest messages; tests lower it. */
    readonly recentCharsMax?: number;
  } = {},
): Extension {
  return defineExtension({
    name: VCC_COMPACTION_EXTENSION,
    hooks: [
      hook(CompactionTask, {
        beforeCompact: async (compaction, api, context) => {
          const base = {
            conversationId: api.conversationId,
            reason: compaction.reason,
            entries: compaction.entries.length,
          };
          if (compaction.reason === "manual") return undefined;
          try {
            const authored = await summarizedAuthored({
              api,
              firstKept: compaction.firstKept,
              context,
            });
            const decision = vccDecision({
              ...compaction,
              authored,
              recentCharsMax: options.recentCharsMax,
            });
            if (decision !== undefined) {
              options.log?.({ ...base, summaryChars: decision.summary.length });
            }
            return decision;
          } catch (error) {
            options.log?.({ ...base, error });
            return undefined;
          }
        },
      }),
    ],
  });
}
