import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  CompactionTask,
  type Conversation,
  createRegistry,
  defineExtension,
  type Extension,
  type Harness,
  hook,
} from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import {
  compactionModeFromEnv,
  createVccCompactionExtension,
  vccDecision,
} from "./compaction-extension";
import { TranscriptBuilder } from "./vcc-fixtures";

const ctx = BACKGROUND_CONTEXT;
const TURNS = ["alpha", "bravo", "charlie", "delta"];

let dir: string;
const open: Harness[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-vcc-"));
});

afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close(ctx);
  await rm(dir, { recursive: true, force: true });
});

/**
 * A root on a 2,000-token window with `extensions` installed in order. Each turn is ~500 tokens
 * (the faux provider counts 4 chars per token), so the fourth turn crosses the 1,500-token
 * threshold and compacts before its request.
 */
async function setup(extensions: readonly Extension[], automatic: boolean) {
  const provider = createScriptedProvider({ contextWindow: 2_000 });
  const registry = createRegistry();
  for (const extension of extensions) registry.install(extension);
  const { harness } = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: {
      models: provider.models,
      registry,
      settings: {
        compaction: {
          enabled: automatic,
          reserveTokens: 500,
          keepRecentTokens: 150,
          backgroundTokens: 0,
        },
      },
    },
    context: ctx,
  });
  open.push(harness);
  const root = await harness.root(ctx, { agent: { model: provider.model } });
  return { provider, root, harness };
}

async function turn(provider: ScriptedProvider, root: Conversation, word: string): Promise<void> {
  provider.enqueue(answer(`ok ${word}`));
  const settled = await (
    await root.submit({ type: "input", content: `${word} `.repeat(330) }, ctx)
  ).wait(ctx);
  if (settled.status !== "done") throw new Error(`turn ${word} did not finish`);
}

/** The head marker's text, or `undefined` when the context has none. */
async function headText(root: Conversation): Promise<string | undefined> {
  const marker = (await root.context(ctx)).head?.model?.[0];
  if (marker?.role !== "user") return undefined;
  return typeof marker.content === "string"
    ? marker.content
    : marker.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("vccDecision", () => {
  it("leaves a manual compaction to the LLM summarizer", () => {
    const t = new TranscriptBuilder();
    t.user("goal");
    expect(vccDecision({ reason: "manual", entries: t.entries })).toBeUndefined();
    expect(vccDecision({ reason: "threshold", entries: t.entries })?.summary).toContain("goal");
    expect(vccDecision({ reason: "overflow", entries: t.entries })).toBeDefined();
  });
});

describe("the pi-vcc compaction extension on a harness", () => {
  it("answers a threshold compaction with a pi-vcc summary and no model call", async () => {
    const logged: unknown[] = [];
    const { provider, root } = await setup(
      [createVccCompactionExtension({ log: (entry) => logged.push(entry) })],
      true,
    );
    for (const word of TURNS) await turn(provider, root, word);

    // The window fills before the third and the fourth turn. Each compaction places a pi-vcc
    // summary and adds no request: one request per turn.
    expect(logged).toEqual([
      expect.objectContaining({ reason: "threshold" }),
      expect.objectContaining({ reason: "threshold" }),
    ]);
    expect(provider.requests).toHaveLength(TURNS.length);
    const head = await headText(root);
    // The second summary folds the first in: the first turn is still there.
    expect(head).toContain("alpha");
    expect(head).toContain("charlie");
    expect(head?.match(/`vcc_recall`/g)).toHaveLength(1);
  });

  it("leaves the Summarize button's compaction to the LLM summarizer", async () => {
    const { provider, root, harness } = await setup([createVccCompactionExtension()], false);
    for (const word of TURNS.slice(0, 3)) await turn(provider, root, word);
    provider.enqueue(answer("LLM SUMMARY"));
    const before = provider.requests.length;

    await harness.waitForTask(await root.compact(undefined, ctx), ctx);
    await root.waitForIdle(ctx);

    expect(provider.requests).toHaveLength(before + 1);
    expect(await headText(root)).toContain("LLM SUMMARY");
  });

  it("runs after an observing pi extension and yields to a summarizing one", async () => {
    const seen: string[] = [];
    const adapted = (name: string, summary: string | undefined): Extension =>
      defineExtension({
        name,
        hooks: [
          hook(CompactionTask, {
            beforeCompact: () => {
              seen.push(name);
              return summary === undefined ? undefined : { summary };
            },
          }),
        ],
      });
    const observing = await setup(
      [adapted("observer", undefined), createVccCompactionExtension()],
      true,
    );
    for (const word of TURNS) await turn(observing.provider, observing.root, word);
    expect(seen).toEqual(["observer", "observer"]);
    expect(await headText(observing.root)).toMatch(/`vcc_recall`/);

    const summarizing = await setup(
      [adapted("summarizer", "ADAPTED SUMMARY"), createVccCompactionExtension()],
      true,
    );
    for (const word of TURNS) await turn(summarizing.provider, summarizing.root, word);
    expect(await headText(summarizing.root)).toContain("ADAPTED SUMMARY");
  });
});

describe("compactionModeFromEnv", () => {
  it("is vcc unless PI_CANOPY_COMPACTION says llm", () => {
    expect(compactionModeFromEnv({})).toBe("vcc");
    expect(compactionModeFromEnv({ PI_CANOPY_COMPACTION: " LLM " })).toBe("llm");
    expect(compactionModeFromEnv({ PI_CANOPY_COMPACTION: "other" })).toBe("vcc");
  });
});
