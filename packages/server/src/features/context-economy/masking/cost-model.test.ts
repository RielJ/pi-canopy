import type { AssistantMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
  breakEvenCalls,
  isCacheBreak,
  recordedTokenPrices,
  removedTokensSaving,
} from "./cost-model";

type Usage = AssistantMessage["usage"];

/** measured: claude-opus-5-5 in `harness.sqlite`, dollars per token. */
const OPUS = { input: 4e-6, output: 20e-6, cacheRead: 0.2e-6, cacheWrite: 5e-6 };

function usage(tokens: { input: number; cacheRead: number; cacheWrite: number }): Usage {
  const cost = {
    input: tokens.input * OPUS.input,
    output: 100 * OPUS.output,
    cacheRead: tokens.cacheRead * OPUS.cacheRead,
    cacheWrite: tokens.cacheWrite * OPUS.cacheWrite,
    total: 0,
  };
  return {
    ...tokens,
    output: 100,
    totalTokens: tokens.input + tokens.cacheRead + tokens.cacheWrite + 100,
    cost: { ...cost, total: cost.input + cost.output + cost.cacheRead + cost.cacheWrite },
  };
}

describe("breakEvenCalls", () => {
  it("is 24·S/M at the measured Opus prices", () => {
    const k = breakEvenCalls({ prices: OPUS, rewriteTokens: 45_000, removedTokens: 30_000 });
    expect(k).toBeCloseTo(24 * (45_000 / 30_000));
    expect(k).toBeCloseTo(36);
  });

  it("is 11.5·S/M when cache reads cost 0.1× input and writes 1.25× (the plans' assumption)", () => {
    const prices = { cacheRead: 0.1, cacheWrite: 1.25 };
    expect(breakEvenCalls({ prices, rewriteTokens: 10, removedTokens: 10 })).toBeCloseTo(11.5);
  });
});

describe("recordedTokenPrices", () => {
  it("averages each bucket's cost over its tokens", () => {
    const prices = recordedTokenPrices([
      usage({ input: 1_000, cacheRead: 50_000, cacheWrite: 2_000 }),
      usage({ input: 500, cacheRead: 0, cacheWrite: 60_000 }),
    ]);
    expect(prices.input).toBeCloseTo(OPUS.input);
    expect(prices.cacheRead).toBeCloseTo(OPUS.cacheRead);
    expect(prices.cacheWrite).toBeCloseTo(OPUS.cacheWrite);
    expect(prices.output).toBeCloseTo(OPUS.output);
  });

  it("leaves a bucket with no tokens undefined", () => {
    expect(
      recordedTokenPrices([usage({ input: 10, cacheRead: 0, cacheWrite: 0 })]).cacheRead,
    ).toBeUndefined();
  });
});

describe("removedTokensSaving", () => {
  it("takes removed tokens out of the read on a warm call", () => {
    const warm = usage({ input: 1_000, cacheRead: 100_000, cacheWrite: 2_000 });
    expect(isCacheBreak(warm)).toBe(false);
    expect(removedTokensSaving({ usage: warm, removedTokens: 10_000, prices: OPUS })).toBeCloseTo(
      10_000 * OPUS.cacheRead,
    );
  });

  it("takes them out of the write on a cache break", () => {
    const cold = usage({ input: 1_000, cacheRead: 20_000, cacheWrite: 90_000 });
    expect(isCacheBreak(cold)).toBe(true);
    expect(removedTokensSaving({ usage: cold, removedTokens: 10_000, prices: OPUS })).toBeCloseTo(
      10_000 * OPUS.cacheWrite,
    );
  });

  it("spills into the next bucket and never saves more than the prompt", () => {
    const warm = usage({ input: 1_000, cacheRead: 5_000, cacheWrite: 2_000 });
    const all = 5_000 * OPUS.cacheRead + 2_000 * OPUS.cacheWrite + 1_000 * OPUS.input;
    expect(removedTokensSaving({ usage: warm, removedTokens: 50_000, prices: OPUS })).toBeCloseTo(
      all,
    );
  });
});
