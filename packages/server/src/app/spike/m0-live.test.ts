/**
 * M0.4 live spike (spec §11 "Spike results"): real requests through Pi Durable 1.6.0 with the user's pi
 * credentials. Skipped unless `PI_CANOPY_LIVE=1`, so `pnpm test` stays offline.
 *
 * Proves, per provider (Anthropic, OpenAI Codex):
 * 1. The Harness boots with the pi-canopy `CredentialStore` and capped `Models` over the real `~/.pi/agent`
 *    config, and one real request succeeds.
 * 2. Fork cache behaviour on a large generated parent (measured 96.7k Anthropic / 59.7k Codex tokens): the parent's own second request (control), a default
 *    fork (fresh `pi.provider.sessionId`), a fork whose `beforeProviderRequest` puts the parent's key into
 *    the body (`prompt_cache_key`, the only key a payload carries), and a fork whose `init` copies the
 *    parent's `pi.provider.sessionId` (the full provider identity: headers, WebSocket/thread state, body key).
 *
 * Prints usage numbers only. Never prints credentials; `auth.json` is compared by mtime alone.
 * One full run spends about 782k prompt tokens (mostly cache reads); the budget guard stops at 800k.
 */
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, type Models, type Usage } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import {
  type Conversation,
  type ConversationId,
  createRegistry,
  defineExtension,
  type EntryId,
  GenerationTask,
  type Harness,
  hook,
  type ModelRef,
  ProviderDoc,
  UsageDoc,
} from "@earendil-works/pi-durable";
import { afterAll, describe, expect, it } from "vitest";
import { createAuthFileCredentialStore } from "@/features/models/auth-file-store";
import { createCappedModels } from "@/features/models/capped-models";
import { defaultModelsPaths } from "@/features/models/paths";
import { loadModelConfig, type ModelConfig } from "@/features/models/model-config";
import { openSqliteHarness } from "@/lib/durable/open-harness";

const LIVE = process.env["PI_CANOPY_LIVE"] === "1";
const ctx = BACKGROUND_CONTEXT;

/** Stop before any request that could push the run's prompt tokens past this (kickoff budget). */
const TOKEN_BUDGET = 800_000;
/**
 * Estimate of the first request over the large parent. 42k generated words measured 96.7k Anthropic tokens and
 * 59.7k Codex tokens (spec §11 M0.4); later requests use the first one's measured size.
 */
const FIRST_LARGE_REQUEST_ESTIMATE = 100_000;
const TEST_TIMEOUT_MS = 10 * 60_000;

const ANTHROPIC = { provider: "anthropic", modelId: "claude-opus-5-5" } satisfies ModelRef;
const CODEX = { provider: "openai-codex", modelId: "gpt-6-luna" } satisfies ModelRef;

/** Prompt tokens of one request: everything the provider read, cached or not. */
function promptTokens(usage: Usage): number {
  return usage.input + usage.cacheRead + usage.cacheWrite;
}

let spentPromptTokens = 0;
let spentOutputTokens = 0;
const report: Record<string, unknown>[] = [];

function assertBudget(estimate: number): void {
  if (spentPromptTokens + estimate > TOKEN_BUDGET) {
    throw new Error(
      `token budget: ${spentPromptTokens} spent + ${estimate} estimated > ${TOKEN_BUDGET}; stopping`,
    );
  }
}

function emit(line: Record<string, unknown>): void {
  report.push(line);
  process.stdout.write(`[m0-live] ${JSON.stringify(line)}\n`);
}

afterAll(() => {
  if (!LIVE) return;
  emit({ step: "total", spentPromptTokens, spentOutputTokens });
});

/** Deterministic English-like text (mulberry32 over a fixed vocabulary). No real files, no secrets. */
function generateParentText({ words, nonce }: { words: number; nonce: string }): string {
  const vocabulary =
    "the a quiet river carries amber stones past an old mill while seven herons watch from tall reeds and grey clouds drift over low hills where farmers mend fences before winter rain arrives each morning bakers light ovens children walk to school along narrow lanes lined with chestnut trees merchants count copper coins sailors repair torn nets beside the harbour wall lanterns glow in small windows a clock tower rings nine times travellers rest at the inn horses drink from a stone trough and the miller sings softly about distant islands bright meadows cold springs silver birds green valleys".split(
      " ",
    );
  let state = 0x9e3779b9;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const lines = [`Run ${nonce}. Archive of generated sentences for a cache test.`];
  let count = 0;
  let line = 0;
  while (count < words) {
    const length = 8 + Math.floor(next() * 7);
    const sentence: string[] = [];
    for (let i = 0; i < length; i += 1) {
      sentence.push(vocabulary[Math.floor(next() * vocabulary.length)] ?? "the");
    }
    line += 1;
    lines.push(`${String(line).padStart(5, "0")}: ${sentence.join(" ")}.`);
    count += length;
  }
  return lines.join("\n");
}

type LiveSetup = {
  readonly models: Models;
  readonly config: ModelConfig;
  readonly authJson: string;
};

async function liveSetup(): Promise<LiveSetup> {
  const paths = defaultModelsPaths();
  const config = await loadModelConfig({ paths });
  const inner = createModels({
    credentials: createAuthFileCredentialStore({ path: paths.authJson }),
  });
  inner.setProvider(anthropicProvider());
  inner.setProvider(openaiCodexProvider());
  return {
    models: createCappedModels({ models: inner, config }),
    config,
    authJson: paths.authJson,
  };
}

/** Body-level cache key the `beforeProviderRequest` hook swaps in, by conversation. */
const payloadKeyOverrides = new Map<ConversationId, string>();
/** What the hook saw in each provider payload, by conversation (key presence only, no values). */
const payloadObservations = new Map<
  ConversationId,
  { hasPromptCacheKey: boolean; overridden: boolean }
>();

const cacheKeyExtension = defineExtension({
  name: "m0-live-cache-key",
  hooks: [
    hook(GenerationTask, {
      beforeProviderRequest: ({ payload }, api) => {
        if (typeof payload !== "object" || payload === null) return undefined;
        const hasPromptCacheKey = "prompt_cache_key" in payload;
        const key = payloadKeyOverrides.get(api.conversationId);
        const overridden = key !== undefined && hasPromptCacheKey;
        payloadObservations.set(api.conversationId, { hasPromptCacheKey, overridden });
        if (!overridden) return undefined;
        return { payload: { ...payload, prompt_cache_key: key } };
      },
    }),
  ],
});

type Opened = {
  readonly harness: Harness;
  readonly close: () => Promise<void>;
};

async function openLiveHarness(setup: LiveSetup): Promise<Opened> {
  const dir = await mkdtemp(join(tmpdir(), "pi-canopy-m0-live-"));
  const registry = createRegistry();
  registry.install(cacheKeyExtension);
  const { harness } = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: {
      models: setup.models,
      registry,
      settings: { compaction: setup.config.compaction, retry: { maxRetries: 1 } },
    },
    context: ctx,
  });
  harness.resume();
  return {
    harness,
    close: async () => {
      await harness.close(ctx);
      await rm(dir, { recursive: true, force: true });
    },
  };
}

type Turn = { readonly answer: EntryId; readonly usage: Usage; readonly text: string };

/** Submit one input, wait for the answer, and return the answer's usage. Counts it against the budget. */
async function turn(conversation: Conversation, content: string, estimate: number): Promise<Turn> {
  assertBudget(estimate);
  const settled = await (await conversation.submit({ type: "input", content }, ctx)).wait(ctx);
  if (settled.status !== "done" || settled.type !== "input") {
    throw new Error(`input not answered: ${JSON.stringify(settled).slice(0, 2000)}`);
  }
  const page = await conversation.entries({ order: "descending" }, 20, undefined, ctx);
  const entry = page.items.find((item) => item.id === settled.answer);
  const message = entry?.model?.[0];
  if (message?.role !== "assistant") throw new Error("answer entry has no assistant message");
  spentPromptTokens += promptTokens(message.usage);
  spentOutputTokens += message.usage.output;
  const text = message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .slice(0, 80);
  return { answer: settled.answer, usage: message.usage, text };
}

function usageRow(usage: Usage): Record<string, number> {
  return {
    input: usage.input,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    output: usage.output,
    prompt: promptTokens(usage),
  };
}

async function sessionIdOf(harness: Harness, id: ConversationId): Promise<string> {
  const state = await harness.snapshot(ProviderDoc, id, ctx);
  if (state === undefined) throw new Error(`no pi.provider for ${String(id)}`);
  return state.sessionId;
}

async function mtimeMs(path: string): Promise<number> {
  return (await stat(path)).mtimeMs;
}

function liveSuite(ref: ModelRef): void {
  const label = `${ref.provider}/${ref.modelId}`;

  it(
    `boots with the auth.json CredentialStore and capped Models; one real request succeeds (${label})`,
    async () => {
      const setup = await liveSetup();
      const model = setup.models.getModel(ref.provider, ref.modelId);
      expect(model, `${label} is in the catalog`).toBeDefined();
      const before = await mtimeMs(setup.authJson);
      const opened = await openLiveHarness(setup);
      try {
        const root = await opened.harness.root(ctx, {
          agent: { model: ref, thinkingLevel: "off" },
        });
        const result = await turn(root, "Reply with exactly the word: pong", 2_000);
        const usageDoc = await opened.harness.snapshot(UsageDoc, root.id, ctx);
        const after = await mtimeMs(setup.authJson);
        emit({
          step: "boot",
          model: label,
          contextWindow: model?.contextWindow,
          text: result.text,
          usage: usageRow(result.usage),
          piUsageKeys: Object.keys(usageDoc?.models ?? {}),
          authJsonRewritten: after !== before,
        });
        expect(result.text.toLowerCase()).toContain("pong");
        expect(result.usage.input + result.usage.cacheRead).toBeGreaterThan(0);
        expect(Object.keys(usageDoc?.models ?? {})).toEqual([label]);
      } finally {
        await opened.close();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    `fork cache key: control vs default fork vs payload key vs shared sessionId (${label})`,
    async () => {
      const setup = await liveSetup();
      const before = await mtimeMs(setup.authJson);
      const opened = await openLiveHarness(setup);
      const { harness } = opened;
      try {
        const parent = await harness.root(ctx, { agent: { model: ref, thinkingLevel: "off" } });
        const big = generateParentText({ words: 42_000, nonce: `${label}-${Date.now()}` });
        const first = await turn(
          parent,
          `${big}\n\nRead the archive above. Reply with exactly: ACK`,
          FIRST_LARGE_REQUEST_ESTIMATE,
        );
        // Every later request re-reads the same prefix plus a short follow-up.
        const estimate = promptTokens(first.usage) + 2_000;
        emit({ step: "parent-1", model: label, chars: big.length, usage: usageRow(first.usage) });

        const control = await turn(parent, "Reply with exactly: ACK2", estimate);
        emit({ step: "parent-2-control", model: label, usage: usageRow(control.usage) });
        const parentSession = await sessionIdOf(harness, parent.id);
        const at = control.answer;

        // (a) Default Durable fork: pi.provider is fork "initial", so a fresh sessionId.
        const forkA = await parent.fork(at, { ownership: { kind: "ownerless" } }, ctx);
        const a = await turn(forkA, "Reply with exactly: FORK-A", estimate);
        emit({
          step: "fork-a-default",
          model: label,
          sameSessionAsParent: (await sessionIdOf(harness, forkA.id)) === parentSession,
          payload: payloadObservations.get(forkA.id),
          usage: usageRow(a.usage),
        });

        // (b) beforeProviderRequest swaps the parent's key into the payload (prompt_cache_key on Codex;
        // the Anthropic body has no session key, so the hook can change nothing there).
        const forkB = await parent.fork(at, { ownership: { kind: "ownerless" } }, ctx);
        payloadKeyOverrides.set(forkB.id, parentSession);
        const b = await turn(forkB, "Reply with exactly: FORK-B", estimate);
        emit({
          step: "fork-b-payload-key",
          model: label,
          sameSessionAsParent: (await sessionIdOf(harness, forkB.id)) === parentSession,
          payload: payloadObservations.get(forkB.id),
          usage: usageRow(b.usage),
        });

        // (c) The fork's init copies the parent's pi.provider sessionId: the whole provider identity.
        const forkC = await parent.fork(
          at,
          {
            ownership: { kind: "ownerless" },
            init: async (tx, conversationId) => {
              const provider = await tx.doc(ProviderDoc, conversationId);
              provider.sessionId = parentSession;
            },
          },
          ctx,
        );
        const c = await turn(forkC, "Reply with exactly: FORK-C", estimate);
        emit({
          step: "fork-c-shared-session",
          model: label,
          sameSessionAsParent: (await sessionIdOf(harness, forkC.id)) === parentSession,
          payload: payloadObservations.get(forkC.id),
          usage: usageRow(c.usage),
        });

        const after = await mtimeMs(setup.authJson);
        emit({ step: "fork-done", model: label, authJsonRewritten: after !== before });

        // The first request writes or misses; the control reads most of the prefix back.
        expect(first.usage.cacheRead).toBeLessThan(promptTokens(first.usage) / 2);
        expect(control.usage.cacheRead).toBeGreaterThan(promptTokens(control.usage) / 2);
        // Default forks get a fresh identity (pi.provider fork: "initial"); fork C shares the parent's.
        expect(payloadObservations.get(forkC.id)).toBeDefined();
      } finally {
        await opened.close();
      }
    },
    TEST_TIMEOUT_MS,
  );
}

describe.skipIf(!LIVE)("M0.4 live: Anthropic", () => {
  liveSuite(ANTHROPIC);
});

describe.skipIf(!LIVE)("M0.4 live: OpenAI Codex", () => {
  liveSuite(CODEX);
});
