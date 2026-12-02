/**
 * M3 masking cost model (plan "Cache arithmetic"). Prices come from recorded `usage.cost`, never
 * from constants, so the model follows whatever the provider billed.
 *
 * A mask step re-writes S tokens (the request from the first edited entry on) and then saves the
 * cache-read price on M removed tokens per later call. It breaks even after
 * K = (write − read) / read · S / M calls. A step on a request that writes the cache anyway costs
 * nothing extra.
 */
import type { AssistantMessage } from "@earendil-works/pi-ai";

type Usage = AssistantMessage["usage"];

/** Dollars per token. */
export type TokenPrices = {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
};

type Bucket = "input" | "cacheRead" | "cacheWrite";

/** Per-token prices averaged over `usages`; a bucket with no tokens is `undefined`. */
export function recordedTokenPrices(usages: readonly Usage[]): {
  readonly [K in keyof TokenPrices]: number | undefined;
} {
  const price = (key: keyof TokenPrices) => {
    let tokens = 0;
    let cost = 0;
    for (const usage of usages) {
      tokens += usage[key];
      cost += usage.cost[key];
    }
    return tokens === 0 ? undefined : cost / tokens;
  };
  return {
    input: price("input"),
    output: price("output"),
    cacheRead: price("cacheRead"),
    cacheWrite: price("cacheWrite"),
  };
}

/** Calls after which a mask step on a warm cache has paid for its rewrite. */
export function breakEvenCalls(input: {
  readonly prices: Pick<TokenPrices, "cacheRead" | "cacheWrite">;
  /** Tokens re-written by the step. */
  readonly rewriteTokens: number;
  /** Tokens removed from every later call. */
  readonly removedTokens: number;
}): number {
  const { prices } = input;
  return (
    ((prices.cacheWrite - prices.cacheRead) / prices.cacheRead) *
    (input.rewriteTokens / input.removedTokens)
  );
}

/** Whether a recorded call wrote more of its prompt to the cache than it read: a cache break. */
export function isCacheBreak(usage: Usage): boolean {
  return usage.cacheWrite > usage.cacheRead;
}

/**
 * Dollars a recorded call would have saved with `removedTokens` fewer prompt tokens. Masked
 * entries are old, so they sit in the cached prefix: on a cache break the removed tokens come out
 * of the write, otherwise out of the read; whatever is left comes out of the next bucket, then
 * fresh input. Never more than the call's own prompt.
 */
export function removedTokensSaving(input: {
  readonly usage: Usage;
  readonly removedTokens: number;
  readonly prices: TokenPrices;
}): number {
  const { usage, prices } = input;
  const order: readonly Bucket[] = isCacheBreak(usage)
    ? ["cacheWrite", "cacheRead", "input"]
    : ["cacheRead", "cacheWrite", "input"];
  let left = input.removedTokens;
  let saved = 0;
  for (const bucket of order) {
    const taken = Math.min(left, usage[bucket]);
    saved += taken * prices[bucket];
    left -= taken;
  }
  return saved;
}
