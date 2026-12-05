/**
 * Replays M3 masking over a recorded thread (slice 9). Walks the thread's own calls in order; on
 * each request the cold-aligned trigger would see as cold, it runs `planMask` and keeps the edits.
 * Every later call is re-priced with the tokens its active context no longer carries, using the
 * thread's recorded prices. Pure; ./replay-cli.ts reads the store.
 *
 * Limits: removed tokens are estimated from the removed characters (`charsPerToken`), and the replay keeps every
 * recorded compaction (it reports how far masking would have pushed each one back, but does not
 * replay the thread without it).
 */
import type { ContextEdit, EntryId } from "@earendil-works/pi-durable";
import type { AssistantMessage, ImageContent, Message } from "@earendil-works/pi-ai";
import { CompactionEntry } from "@earendil-works/pi-durable";
import type { CommandTools } from "../command";
import { activeRange } from "./active-range";
import {
  type TokenPrices,
  isCacheBreak,
  recordedTokenPrices,
  removedTokensSaving,
} from "./cost-model";
import {
  type ColdReason,
  type MaskEntry,
  type MaskPolicy,
  type WarmMaskPolicy,
  coldReason,
  messageChars,
  planMask,
  warmMaskPlan,
} from "./plan-mask";

/** A stored entry as the replay reads it. */
export type MaskReplayEntry = MaskEntry & { readonly conversationId: number };

type Usage = AssistantMessage["usage"];

/** The planner's unit: pi-ai's `estimateMessageTokens` and Durable's cut both use chars/4. */
const PLANNER_CHARS_PER_TOKEN = 4;

/**
 * measured: 2.15 chars per billed token, pooled over 732 call-to-call intervals in
 * `harness.sqlite` (text, thinking and tool-call JSON added between two calls, against the growth of
 * the recorded prompt; median 2.22, IQR 2.02–2.40). chars/4 undercounts it by about 1.9×.
 */
export const MEASURED_CHARS_PER_TOKEN = 2.15;

/**
 * Anthropic bills an image at about width·height/750 tokens and scales large images down to
 * ~1.15 megapixels, so one image costs at most ~1,600 tokens
 * (docs.anthropic.com/en/docs/build-with-claude/vision, "Calculate image costs").
 */
const IMAGE_TOKENS_MAX = 1_600;
const IMAGE_PIXELS_PER_TOKEN = 750;
/** PNG signature plus the IHDR chunk header: width and height follow at bytes 16–23. */
const PNG_DIMENSIONS_END = 24;

/** Estimated tokens of one image: from a PNG's own size, else the cap. */
export function imageTokens(image: ImageContent): number {
  if (image.mimeType !== "image/png") return IMAGE_TOKENS_MAX;
  const head = Buffer.from(image.data.slice(0, 32), "base64");
  if (head.length < PNG_DIMENSIONS_END) return IMAGE_TOKENS_MAX;
  const pixels = head.readUInt32BE(16) * head.readUInt32BE(20);
  return Math.min(IMAGE_TOKENS_MAX, Math.ceil(pixels / IMAGE_PIXELS_PER_TOKEN));
}

function messageImageTokens(message: Message): number {
  if (message.role !== "user" && message.role !== "toolResult") return 0;
  if (typeof message.content === "string") return 0;
  let tokens = 0;
  for (const block of message.content) if (block.type === "image") tokens += imageTokens(block);
  return tokens;
}

function usageOf(entry: MaskEntry): Usage | undefined {
  const message = entry.model?.length === 1 ? entry.model[0] : undefined;
  return message?.role === "assistant" ? message.usage : undefined;
}

function promptTokens(usage: Usage): number {
  return usage.input + usage.cacheRead + usage.cacheWrite;
}

export type CompactionReplay = {
  readonly compactionId: number;
  /** Prompt tokens of the newest call before the compaction. */
  readonly contextTokens: number;
  /** Tokens masking would have removed from that call. */
  readonly removedTokens: number;
};

export type MaskReplayRow = {
  readonly conversationId: number;
  readonly calls: number;
  /** Mask steps that found something to mask, by why the request was cold. */
  readonly steps: Readonly<Record<ColdReason, number>>;
  /** Warm steps: the prompt was near the compaction threshold and masking brought it back under. */
  readonly nearThresholdSteps: number;
  /** Warm steps of the large-result rule (`warmMaskPlan`). */
  readonly warmSteps: number;
  /** Steps on a call the recording shows reading a warm cache: each is one extra cache break. */
  readonly addedBreaks: number;
  /** Request text characters (images not counted), summed over the calls, recorded and masked. */
  readonly requestChars: number;
  readonly requestCharsMasked: number;
  /** Cold requests where the plan found nothing to mask. */
  readonly emptySteps: number;
  /** Cold steps on a call the recording shows reading a warm cache: the trigger misjudged it. */
  readonly misjudgedSteps: number;
  readonly baselineCost: number;
  /** Dollars the removed tokens would have saved over the recorded calls. */
  readonly savedCost: number;
  /** Extra cache writes of steps on a warm cache (S tokens at write minus read price). */
  readonly warmStepCost: number;
  readonly meanTokens: number;
  readonly meanTokensMasked: number;
  readonly peakTokens: number;
  readonly peakTokensMasked: number;
  /** Estimated image tokens over all prompt tokens, summed over the calls. */
  readonly imageShare: number;
  readonly compactions: readonly CompactionReplay[];
};

function pricesFor(usages: readonly Usage[]): TokenPrices {
  const recorded = recordedTokenPrices(usages);
  return {
    input: recorded.input ?? 0,
    output: recorded.output ?? 0,
    cacheRead: recorded.cacheRead ?? 0,
    cacheWrite: recorded.cacheWrite ?? 0,
  };
}

/** `range` with every kept edit whose target is in it, on its newest entry (as one mask write). */
function withEdits(
  range: readonly MaskReplayEntry[],
  kept: ReadonlyMap<EntryId, { readonly edit: ContextEdit }>,
): MaskReplayEntry[] {
  const ids = new Set(range.map((entry) => entry.id));
  const edits = [...kept.values()].map((k) => k.edit).filter((edit) => ids.has(edit.target));
  const last = range.at(-1);
  if (edits.length === 0 || last === undefined) return [...range];
  return [...range.slice(0, -1), { ...last, edits: [...(last.edits ?? []), ...edits] }];
}

export function replayMasking(input: {
  readonly conversationId: number;
  /** Every entry the conversation sees, oldest first, a fork's inherited ones included. */
  readonly visible: readonly MaskReplayEntry[];
  readonly policy: MaskPolicy;
  readonly commandTools: CommandTools;
  readonly ttlMs: number;
  /**
   * Also step on a warm request whose prompt is within `margin` of `threshold` (where Durable starts
   * compacting), when the mask brings it back under: the compaction would break the cache anyway.
   */
  readonly nearThreshold?: { readonly threshold: number; readonly margin: number };
  /** Also step on a warm request when `warmMaskPlan` accepts the plan, as the live trigger does. */
  readonly warm?: WarmMaskPolicy;
  /** Characters per billed token, to turn removed text into tokens. Default: measured. */
  readonly charsPerToken?: number;
}): MaskReplayRow {
  const { conversationId, visible } = input;
  const charsPerToken = input.charsPerToken ?? MEASURED_CHARS_PER_TOKEN;
  const billed = (plannerTokens: number) =>
    (plannerTokens * PLANNER_CHARS_PER_TOKEN) / charsPerToken;
  const ownCalls = visible.flatMap((entry, index) => {
    const usage = entry.conversationId === conversationId ? usageOf(entry) : undefined;
    return usage === undefined ? [] : [{ index, usage }];
  });
  const prices = pricesFor(ownCalls.map((call) => call.usage));
  const kept = new Map<
    EntryId,
    { readonly edit: ContextEdit; readonly tokens: number; readonly chars: number }
  >();
  const steps: Record<ColdReason, number> = { first: 0, tools: 0, compaction: 0, ttl: 0 };
  let nearThresholdSteps = 0;
  let warmSteps = 0;
  let addedBreaks = 0;
  let requestChars = 0;
  let requestCharsMasked = 0;
  let emptySteps = 0;
  let misjudgedSteps = 0;
  let warmStepCost = 0;
  let baselineCost = 0;
  let savedCost = 0;
  let tokens = 0;
  let tokensMasked = 0;
  let peakTokens = 0;
  let peakTokensMasked = 0;
  let imageTokensSum = 0;
  const removedBefore = new Map<number, { contextTokens: number; removedTokens: number }>();

  ownCalls.forEach(({ index, usage }, callIndex) => {
    const entry = visible[index];
    const message = entry?.model?.[0];
    if (entry === undefined || message?.role !== "assistant") return;
    const range = activeRange(visible.slice(0, index));
    const ids = new Set(range.map((e) => e.id));
    const removedTokens = () => {
      let sum = 0;
      for (const [target, { tokens: saved }] of kept) if (ids.has(target)) sum += saved;
      return sum;
    };
    const removedChars = () => {
      let sum = 0;
      for (const [target, { chars }] of kept) if (ids.has(target)) sum += chars;
      return sum;
    };
    // A fork's first request never reuses the parent's cache (plan "Forks", measured).
    const reason =
      callIndex === 0
        ? "first"
        : coldReason({ entries: range, now: message.timestamp, ttlMs: input.ttlMs });
    const near = input.nearThreshold;
    const before = promptTokens(usage) - removedTokens();
    const nearNow =
      reason === undefined && near !== undefined && before >= near.threshold * (1 - near.margin);
    if (reason !== undefined || nearNow || input.warm !== undefined) {
      const entries = withEdits(range, kept);
      const full = planMask({
        entries,
        policy: input.policy,
        commandTools: input.commandTools,
        largeResultChars: input.warm?.minResultChars,
      });
      const nearAccepted =
        nearNow && full !== undefined && before - billed(full.savedTokens) < (near?.threshold ?? 0);
      const warmPlan =
        reason !== undefined || nearAccepted || full === undefined || input.warm === undefined
          ? undefined
          : warmMaskPlan({ plan: full, entries, warm: input.warm });
      const plan = reason !== undefined || nearAccepted ? full : warmPlan;
      if (plan === undefined) {
        if (reason !== undefined) emptySteps++;
      } else {
        if (reason !== undefined) steps[reason]++;
        else if (nearAccepted) nearThresholdSteps++;
        else warmSteps++;
        for (const edit of plan.edits) {
          const saved = plan.savedByTarget.get(edit.target) ?? 0;
          kept.set(edit.target, {
            edit,
            tokens: billed(saved),
            chars: saved * PLANNER_CHARS_PER_TOKEN,
          });
        }
        if (!isCacheBreak(usage)) {
          addedBreaks++;
          if (reason !== undefined) misjudgedSteps++;
          const first = Math.min(...plan.edits.map((edit) => edit.target));
          const rewriteChars = range
            .filter((e) => e.id >= first)
            .flatMap((e) => e.model ?? [])
            .reduce((sum, m) => sum + messageChars(m), 0);
          const rewrite = Math.min(usage.cacheRead, rewriteChars / charsPerToken);
          warmStepCost += rewrite * (prices.cacheWrite - prices.cacheRead);
        }
      }
    }
    const removed = removedTokens();
    const prompt = promptTokens(usage);
    const masked = Math.max(0, prompt - removed);
    baselineCost += usage.cost.total;
    savedCost += removedTokensSaving({ usage, removedTokens: removed, prices });
    tokens += prompt;
    tokensMasked += masked;
    const chars = range.flatMap((e) => e.model ?? []).reduce((sum, m) => sum + messageChars(m), 0);
    requestChars += chars;
    requestCharsMasked += Math.max(0, chars - removedChars());
    peakTokens = Math.max(peakTokens, prompt);
    peakTokensMasked = Math.max(peakTokensMasked, masked);
    imageTokensSum += range
      .flatMap((e) => e.model ?? [])
      .reduce((sum, m) => sum + messageImageTokens(m), 0);
    // Durable compacts before the next request; remember this call for the next own compaction.
    removedBefore.set(index, { contextTokens: prompt, removedTokens: removed });
  });

  const compactions: CompactionReplay[] = [];
  let latest: { contextTokens: number; removedTokens: number } | undefined;
  visible.forEach((entry, index) => {
    latest = removedBefore.get(index) ?? latest;
    if (entry.kind !== CompactionEntry.kind || entry.conversationId !== conversationId) return;
    if (latest !== undefined) compactions.push({ compactionId: entry.id, ...latest });
  });

  const calls = ownCalls.length;
  return {
    conversationId,
    calls,
    steps,
    nearThresholdSteps,
    warmSteps,
    addedBreaks,
    requestChars,
    requestCharsMasked,
    emptySteps,
    misjudgedSteps,
    baselineCost,
    savedCost,
    warmStepCost,
    meanTokens: calls === 0 ? 0 : tokens / calls,
    meanTokensMasked: calls === 0 ? 0 : tokensMasked / calls,
    peakTokens,
    peakTokensMasked,
    imageShare: tokens === 0 ? 0 : imageTokensSum / tokens,
    compactions,
  };
}

function money(n: number): string {
  return `$${n.toFixed(2)}`;
}

function k(n: number): string {
  return `${(n / 1000).toFixed(0)}k`;
}

/** One line per thread with calls, then the totals and the compactions masking would push back. */
export function formatMaskReplay(input: {
  readonly rows: readonly MaskReplayRow[];
  /** Durable compacts above this many context tokens (window − reserve). */
  readonly threshold: number;
}): string {
  const rows = input.rows.filter((row) => row.calls > 0);
  const header =
    "thread  calls  steps f/T/c/t/near  mean tok  masked  peak tok  masked  img%   cost    saved  warm cost";
  const lines = rows.map((row) =>
    [
      String(row.conversationId).padStart(6),
      String(row.calls).padStart(5),
      `${row.steps.first}/${row.steps.tools}/${row.steps.compaction}/${row.steps.ttl}/${row.nearThresholdSteps}`.padStart(
        18,
      ),
      k(row.meanTokens).padStart(8),
      k(row.meanTokensMasked).padStart(6),
      k(row.peakTokens).padStart(8),
      k(row.peakTokensMasked).padStart(6),
      (row.imageShare * 100).toFixed(1).padStart(4),
      money(row.baselineCost).padStart(7),
      money(row.savedCost).padStart(7),
      money(row.warmStepCost).padStart(9),
    ].join("  "),
  );
  const sum = (pick: (row: MaskReplayRow) => number) => rows.reduce((s, r) => s + pick(r), 0);
  const calls = sum((r) => r.calls);
  const baseline = sum((r) => r.baselineCost);
  const saved = sum((r) => r.savedCost);
  const warmCost = sum((r) => r.warmStepCost);
  const coldSteps = sum((r) => r.steps.first + r.steps.tools + r.steps.compaction + r.steps.ttl);
  const meanTokens = sum((r) => r.meanTokens * r.calls) / Math.max(1, calls);
  const meanMasked = sum((r) => r.meanTokensMasked * r.calls) / Math.max(1, calls);
  const images =
    sum((r) => r.imageShare * r.meanTokens * r.calls) / Math.max(1, meanTokens * calls);
  const compactions = rows.flatMap((row) => row.compactions);
  const pushedBack = compactions.filter(
    (c) =>
      c.contextTokens >= input.threshold && c.contextTokens - c.removedTokens < input.threshold,
  ).length;
  const compactionLines = compactions.map(
    (c) =>
      `  compaction ${c.compactionId}: ${k(c.contextTokens)} tokens before, ${k(c.removedTokens)} masked (${k(c.contextTokens - c.removedTokens)} left)`,
  );
  return [
    header,
    ...lines,
    "",
    `${rows.length} threads, ${calls} calls: ${coldSteps} cold mask steps (${sum((r) => r.misjudgedSteps)} on a call the recording shows warm; ${sum((r) => r.emptySteps)} cold requests had nothing to mask), ${sum((r) => r.nearThresholdSteps)} near-threshold steps.`,
    `${sum((r) => r.warmSteps)} warm large-result steps; ${sum((r) => r.addedBreaks)} steps on a call the recording shows warm (one extra cache break each).`,
    `Request chars summed over calls: ${sum((r) => r.requestChars)} → ${sum((r) => r.requestCharsMasked)} (mean ${k(sum((r) => r.requestChars) / Math.max(1, calls))} → ${k(sum((r) => r.requestCharsMasked) / Math.max(1, calls))} per call).`,
    `Mean prompt ${k(meanTokens)} → ${k(meanMasked)} tokens; images ${(images * 100).toFixed(1)}% of prompt tokens (est.).`,
    `Cost ${money(baseline)} recorded; masking saves ${money(saved)} (est.), minus ${money(warmCost)} for steps on a warm cache: net ${money(saved - warmCost)} (${((100 * (saved - warmCost)) / Math.max(baseline, 1e-9)).toFixed(1)}%).`,
    `${compactions.length} compactions; ${pushedBack} of the ${compactions.filter((c) => c.contextTokens >= input.threshold).length} above the ${k(input.threshold)} threshold would have stayed under it after masking:`,
    ...compactionLines,
  ].join("\n");
}
