/**
 * Builds a compaction summary with the vendored pi-vcc core, the way pi-vcc 0.12.1's
 * `before-compact` hook does: the brief's token budget scales with the transcript and is converted
 * to characters with a chars-per-token ratio calibrated on the node's own usage. No model call.
 */
import { calculateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { compileRanked } from "../vendor/pi-vcc/summarize";
import {
  calibrateCharsPerToken,
  estimateMessageContentChars,
  type TokenEstimateCalibration,
} from "../vendor/pi-vcc/token-estimate";
import { type UserWords, userWordsBlock, withUserWords } from "./user-words";
import { taskBlock, type VccInput } from "./vcc-input";

/** pi-vcc 0.12.1 hooks/before-compact.ts: floor, ceiling and per-block growth of the brief. */
const BRIEF_BUDGET_TOKENS = 1_100;
const BRIEF_CEILING_TOKENS = 2_000;
const BRIEF_TOKENS_PER_BLOCK = 15;

/** Durable's recorded LLM summaries run 6.3–15.9k chars; a pi-vcc summary never exceeds the largest. */
export const SUMMARY_CHARS_MAX = 16_000;

/** pi-vcc's separator between the header sections, the brief and the recall note. */
const SEPARATOR = "\n\n---\n\n";

/**
 * Chars per token from the newest assistant message with usage: its context tokens cover every
 * message up to and including it, plus the earlier summary. Like pi's `tokensBefore`, they also
 * cover the system prompt and tools; the ratio is clamped either way.
 */
export function calibration(input: VccInput): TokenEstimateCalibration {
  const { messages } = input;
  const index = messages.findLastIndex(
    (message) => message.role === "assistant" && calculateContextTokens(message.usage) > 0,
  );
  const measured = messages[index];
  if (measured?.role !== "assistant") return calibrateCharsPerToken(0, undefined);
  let chars = input.previousSummary?.length ?? 0;
  for (const earlier of messages.slice(0, index + 1)) {
    chars += estimateMessageContentChars(earlier.content);
  }
  return calibrateCharsPerToken(chars, calculateContextTokens(measured.usage));
}

/**
 * Drops the oldest brief lines until the summary fits `max`. The brief is the second-to-last part;
 * the header sections and the recall note stay. Without that shape, keeps the newest lines.
 */
export function capSummary(summary: string, max = SUMMARY_CHARS_MAX): string {
  if (summary.length <= max) return summary;
  const parts = summary.split(SEPARATOR);
  const briefIndex = parts.length - 2;
  const brief = parts.length >= 3 ? parts[briefIndex] : undefined;
  if (brief !== undefined) {
    const lines = brief.split("\n");
    const others = summary.length - brief.length;
    const marker = (n: number) => `...(${n} earlier lines omitted)\n`;
    let size = brief.length;
    let dropped = 0;
    for (const line of lines) {
      if (others + size + marker(dropped).length <= max) break;
      size -= line.length + 1;
      dropped++;
    }
    if (dropped < lines.length) {
      parts[briefIndex] = marker(dropped) + lines.slice(dropped).join("\n");
      return parts.join(SEPARATOR);
    }
  }
  // No brief to shorten, or dropping all of it is not enough: keep the newest characters.
  return summary.slice(-max);
}

/**
 * `[Task]` block, pi-vcc summary, the coordination block (./coordination.ts), then the user-words
 * block from `userWords.authored`, the authored messages the compaction summarizes
 * (./user-words.ts). Only the pi-vcc part goes through `capSummary`; the other blocks cap
 * themselves.
 */
export function vccSummary(
  input: VccInput,
  userWords: Omit<UserWords, "taskEntryId"> = { authored: [] },
  coordination = "",
): string {
  const { charsPerToken } = calibration(input);
  const summary = compileRanked({
    messages: [...input.messages],
    sourceIndices: [...input.sourceIndices],
    ...(input.previousSummary === undefined ? {} : { previousSummary: input.previousSummary }),
    ranking: {
      maxBriefChars: Math.round(BRIEF_BUDGET_TOKENS * charsPerToken),
      maxBriefCharsCeiling: Math.round(BRIEF_CEILING_TOKENS * charsPerToken),
      briefCharsPerBlock: Math.round(BRIEF_TOKENS_PER_BLOCK * charsPerToken),
    },
  });
  const capped = capSummary(summary);
  const withTask = input.task === undefined ? capped : `${taskBlock(input.task)}\n\n${capped}`;
  return withUserWords(
    coordination === "" ? withTask : `${withTask}\n\n${coordination}`,
    userWordsBlock({ ...userWords, taskEntryId: input.task?.entryId }),
  );
}
