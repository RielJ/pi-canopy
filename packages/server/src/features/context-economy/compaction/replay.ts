/**
 * Replays a recorded compaction through pi-vcc (M3 slice 6): rebuilds the entries Durable's LLM
 * summarizer replaced and compares the two summaries. Pure; ./replay-cli.ts reads the store.
 */
import type { Message } from "@earendil-works/pi-ai";
import { CompactionEntry } from "@earendil-works/pi-durable";
import { authoredMessages } from "./user-words";
import { type VccEntry, vccInput } from "./vcc-input";
import { vccSummary } from "./vcc-summary";

/** A stored entry as the replay reads it: `head` is set on compaction entries (the first kept id). */
export type ReplayEntry = VccEntry & { readonly head?: number };

type Usage = Extract<Message, { role: "assistant" }>["usage"];

function usageOf(entry: ReplayEntry): Usage | undefined {
  const message = entry.model?.[0];
  return message?.role === "assistant" ? message.usage : undefined;
}

/**
 * What compaction `compaction` replaced, from the entries its conversation sees (oldest first):
 * the earlier compaction's marker, then every entry from that compaction's first kept entry up to
 * this one's. The same entries Durable passes to `beforeCompact`.
 */
export function replacedEntries(
  visible: readonly ReplayEntry[],
  compaction: ReplayEntry,
): ReplayEntry[] {
  const firstKept = compaction.head;
  if (firstKept === undefined) throw new Error(`entry ${compaction.id} has no head`);
  const before = visible.filter((entry) => entry.id < compaction.id);
  const previous = before.findLast((entry) => entry.kind === CompactionEntry.kind);
  const start = previous?.head ?? Number.NEGATIVE_INFINITY;
  const range = before.filter(
    (entry) => entry.kind !== CompactionEntry.kind && entry.id >= start && entry.id < firstKept,
  );
  return previous === undefined ? range : [previous, ...range];
}

/** Dollars per token, from the recorded calls' own costs. */
export type Prices = { readonly input: number; readonly output: number };

export function recordedPrices(entries: readonly ReplayEntry[]): Prices | undefined {
  let input = 0;
  let output = 0;
  let inputCost = 0;
  let outputCost = 0;
  for (const entry of entries) {
    const usage = usageOf(entry);
    if (usage === undefined) continue;
    input += usage.input;
    output += usage.output;
    inputCost += usage.cost.input;
    outputCost += usage.cost.output;
  }
  return input === 0 || output === 0
    ? undefined
    : { input: inputCost / input, output: outputCost / output };
}

/** Tokens of the newest request before `compactionId`: what the LLM summarizer read. */
export function contextTokensBefore(
  visible: readonly ReplayEntry[],
  compactionId: number,
): number | undefined {
  const usage = visible
    .filter((entry) => entry.id < compactionId)
    .map(usageOf)
    .findLast((u) => u !== undefined);
  return usage === undefined
    ? undefined
    : usage.input + usage.cacheRead + usage.cacheWrite + usage.output;
}

/** The text of a compaction marker, without the `<summary>` wrapper Durable adds. */
export function markerText(entry: ReplayEntry): string {
  const message = entry.model?.[0];
  if (message?.role !== "user") return "";
  const text =
    typeof message.content === "string"
      ? message.content
      : message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  return /<summary>\n?([\s\S]*?)\n?<\/summary>/.exec(text)?.[1] ?? text;
}

export type ReplayRow = {
  readonly compactionId: number;
  readonly conversationId: number;
  readonly replaced: number;
  readonly contextTokens: number | undefined;
  /** The recorded LLM summary. */
  readonly llmChars: number;
  /** Estimated: context tokens at the input price plus the summary (chars/4) at the output price. */
  readonly llmCostEstimate: number | undefined;
  readonly vccChars: number;
  readonly vccMs: number;
  readonly llmSummary: string;
  readonly vccSummary: string;
};

/** Durable's wrapping of a summary in its head marker (dist/harness/compaction.js, placeSummary). */
function wrapped(summary: string): string {
  return `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${summary}\n</summary>`;
}

export function replayCompaction(input: {
  readonly conversationId: number;
  readonly visible: readonly ReplayEntry[];
  readonly compaction: ReplayEntry;
  /**
   * pi-vcc summaries of earlier compactions by entry id. The earlier marker is replaced with its
   * pi-vcc summary, so a chain replays as pi-vcc alone would run it.
   */
  readonly chained?: ReadonlyMap<number, string>;
}): ReplayRow {
  const { visible, compaction } = input;
  const replaced = replacedEntries(visible, compaction).map((entry) => {
    const own = entry.kind === CompactionEntry.kind ? input.chained?.get(entry.id) : undefined;
    return own === undefined
      ? entry
      : { ...entry, model: [{ role: "user" as const, content: wrapped(own), timestamp: 0 }] };
  });
  const start = performance.now();
  // Every authored message up to the last replaced entry, as the hook reads them from history.
  const lastReplaced = Math.max(...replaced.map((entry) => entry.id));
  const summary = vccSummary(vccInput(replaced), {
    authored: authoredMessages(visible, lastReplaced + 1),
  });
  const vccMs = performance.now() - start;
  const llmSummary = markerText(compaction);
  const contextTokens = contextTokensBefore(visible, compaction.id);
  const prices = recordedPrices(visible.filter((entry) => entry.id < compaction.id));
  return {
    compactionId: compaction.id,
    conversationId: input.conversationId,
    replaced: replaced.length,
    contextTokens,
    llmChars: llmSummary.length,
    llmCostEstimate:
      prices === undefined || contextTokens === undefined
        ? undefined
        : contextTokens * prices.input + (llmSummary.length / 4) * prices.output,
    vccChars: summary.length,
    vccMs,
    llmSummary,
    vccSummary: summary,
  };
}

function money(n: number | undefined): string {
  return n === undefined ? "-" : `$${n.toFixed(3)}`;
}

/** One line per compaction, then the totals. */
export function formatReplay(rows: readonly ReplayRow[]): string {
  const header =
    "compaction  thread  replaced  ctx tokens  llm chars  llm cost (est)  vcc chars  vcc ms";
  const lines = rows.map((row) =>
    [
      String(row.compactionId).padEnd(10),
      String(row.conversationId).padStart(6),
      String(row.replaced).padStart(8),
      String(row.contextTokens ?? "-").padStart(10),
      String(row.llmChars).padStart(9),
      money(row.llmCostEstimate).padStart(14),
      String(row.vccChars).padStart(9),
      row.vccMs.toFixed(0).padStart(6),
    ].join("  "),
  );
  const cost = rows.reduce((sum, row) => sum + (row.llmCostEstimate ?? 0), 0);
  const slowest = rows.reduce((max, row) => Math.max(max, row.vccMs), 0);
  return [
    header,
    ...lines,
    "",
    `${rows.length} compactions: LLM summaries cost about ${money(cost)} (est.); pi-vcc costs $0, slowest ${slowest.toFixed(0)} ms.`,
  ].join("\n");
}
