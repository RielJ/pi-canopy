/**
 * `pnpm --filter @pi-canopy/server replay-masking [--db <db>] [--conversation <id>]...
 *   [--keep-tokens <n>] [--keep-rounds <n>] [--min-chars <n>] [--threshold <n>] [--margin <f>]
 *   [--cold-only] [--no-warm] [--no-near] [--warm-min-chars <n>] [--warm-gain <n>] [--chars-per-token <n>]
 *   [--ttl-min <n>] [--out <file.md>]`
 *
 * Replays M3 masking over the recorded threads (slice 9) and prints, per thread, the mask steps
 * the trigger would take (on a cold request; near the compaction threshold or on a warm request
 * whose large results add up, unless `--cold-only`, `--no-near` or `--no-warm`; the live trigger takes cold and warm steps, not
 * near-threshold ones), the request chars before and
 * after, the prompt tokens before and after, the image share, and
 * the recorded cost next to the estimated saving. It reads a copy of the harness file (default:
 * the server's), so the live server is never touched. The policy flags override
 * `DEFAULT_MASK_POLICY`, to compare settings.
 */
import { writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import type { ConversationId } from "@earendil-works/pi-durable";
import { defaultServerPaths } from "@/app/config";
import { DEFAULT_COMMAND_TOOLS } from "../command";
import { conversationIds, visibleEntries, withStoreCopy } from "../replay-store";
import {
  DEFAULT_MASK_POLICY,
  DEFAULT_WARM_MASK_POLICY,
  type MaskPolicy,
  type WarmMaskPolicy,
} from "./plan-mask";
import { MEASURED_CHARS_PER_TOKEN, formatMaskReplay, replayMasking } from "./replay";

const USAGE =
  "usage: replay-masking [--db <harness.sqlite>] [--conversation <id>]... [--keep-tokens <n>] [--keep-rounds <n>] [--min-chars <n>] [--threshold <n>] [--margin <f>] [--cold-only] [--no-warm] [--no-near] [--warm-min-chars <n>] [--warm-gain <n>] [--chars-per-token <n>] [--ttl-min <n>] [--out <file.md>]";

/**
 * Where Durable starts a (background) compaction: window − reserveTokens − backgroundTokens
 * (pi-durable 1.6.0 `harness/generation.js`, thresholdCompaction). Canopy caps windows at 200k,
 * `~/.pi/agent/settings.json` sets reserveTokens 20,000, and backgroundTokens is Durable's 32,768.
 * The 14 recorded compactions ran at 150–196k tokens, all above it.
 */
const DEFAULT_THRESHOLD = 200_000 - 20_000 - 32_768;
/** From the plan (slice 11): a warm step is allowed within ~10% of the threshold. */
const DEFAULT_MARGIN = 0.1;
/** measured: `cacheWrite1h` is 0 on every recorded call, so the provider's 5-minute TTL applies. */
const DEFAULT_TTL_MIN = 5;

function positive(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--${name} needs a positive number`);
  return n;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      db: { type: "string" },
      conversation: { type: "string", multiple: true },
      "keep-tokens": { type: "string" },
      "keep-rounds": { type: "string" },
      "min-chars": { type: "string" },
      threshold: { type: "string" },
      margin: { type: "string" },
      "cold-only": { type: "boolean" },
      "no-warm": { type: "boolean" },
      "no-near": { type: "boolean" },
      "warm-min-chars": { type: "string" },
      "warm-gain": { type: "string" },
      "chars-per-token": { type: "string" },
      "ttl-min": { type: "string" },
      out: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const db = values.db ?? defaultServerPaths().harnessDb;
  if (!existsSync(db)) {
    process.stderr.write(`no harness file at ${db}\n`);
    return 1;
  }
  const policy: MaskPolicy = {
    ...DEFAULT_MASK_POLICY,
    keepRecentTokens: positive(
      "keep-tokens",
      values["keep-tokens"],
      DEFAULT_MASK_POLICY.keepRecentTokens,
    ),
    keepRecentRounds: positive(
      "keep-rounds",
      values["keep-rounds"],
      DEFAULT_MASK_POLICY.keepRecentRounds,
    ),
    minResultChars: positive("min-chars", values["min-chars"], DEFAULT_MASK_POLICY.minResultChars),
  };
  const warm: WarmMaskPolicy = {
    minResultChars: positive(
      "warm-min-chars",
      values["warm-min-chars"],
      DEFAULT_WARM_MASK_POLICY.minResultChars,
    ),
    minGainChars: positive("warm-gain", values["warm-gain"], DEFAULT_WARM_MASK_POLICY.minGainChars),
  };
  const warmOn = values["cold-only"] !== true && values["no-warm"] !== true;
  const nearOn = values["cold-only"] !== true && values["no-near"] !== true;
  const threshold = positive("threshold", values.threshold, DEFAULT_THRESHOLD);
  const charsPerToken = positive(
    "chars-per-token",
    values["chars-per-token"],
    MEASURED_CHARS_PER_TOKEN,
  );
  const margin = positive("margin", values.margin, DEFAULT_MARGIN);
  const ttlMs = positive("ttl-min", values["ttl-min"], DEFAULT_TTL_MIN) * 60_000;
  const wanted = new Set((values.conversation ?? []).map(Number));

  return withStoreCopy(db, async (storage) => {
    const ids: ConversationId[] = (await conversationIds(storage)).filter(
      (id) => wanted.size === 0 || wanted.has(id),
    );
    const rows = [];
    for (const conversationId of ids) {
      const visible = await visibleEntries(storage, conversationId);
      rows.push(
        replayMasking({
          conversationId,
          visible,
          policy,
          commandTools: DEFAULT_COMMAND_TOOLS,
          ttlMs,
          charsPerToken,
          ...(nearOn ? { nearThreshold: { threshold, margin } } : {}),
          ...(warmOn ? { warm } : {}),
        }),
      );
    }
    const settings = `policy: keep ${policy.keepRecentTokens} tokens and ${policy.keepRecentRounds} rounds, results ≥ ${policy.minResultChars} chars; ${charsPerToken} chars/token; TTL ${ttlMs / 60_000} min; ${nearOn ? `near-threshold steps within ${margin * 100}% of ${threshold}` : "no near-threshold steps"}; ${warmOn ? `warm steps for results ≥ ${warm.minResultChars} chars once they remove ≥ ${warm.minGainChars}` : "no warm large-result steps"}`;
    const table = `${settings}\n\n${formatMaskReplay({ rows, threshold })}`;
    process.stdout.write(`${table}\n`);
    if (values.out !== undefined) {
      await writeFile(values.out, `# M3 masking replay\n\n\`\`\`\n${table}\n\`\`\`\n`);
      process.stdout.write(`saved ${values.out}\n`);
    }
    return 0;
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main();
}
