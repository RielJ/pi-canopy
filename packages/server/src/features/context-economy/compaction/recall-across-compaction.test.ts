/**
 * M3 slice 5: after a pi-vcc compaction replaces a tool result, `recall` with a `#N` from the
 * summary returns that result as it was stored. Real Harness, scripted provider.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type Conversation,
  createRegistry,
  defineExtension,
  defineTool,
  type Harness,
} from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
  toolResultTexts,
} from "@/lib/durable/testing/scripted-provider";
import { createContextEconomy } from "../context-economy";
import { createVccCompactionExtension } from "./compaction-extension";

const ctx = BACKGROUND_CONTEXT;
/** A line only the probe's output holds, so a recall that returns it returned the original. */
const PROBE_LINE = "probe-sentinel 7f3e: the build cache lives in /var/cache/zebra";

let dir: string;
const open: Harness[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-vcc-recall-"));
});

afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close(ctx);
  await rm(dir, { recursive: true, force: true });
});

const probeTool = defineTool({
  name: "probe",
  description: "Report where the build cache is.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  execute: async () => ({ output: [{ type: "text", text: PROBE_LINE }] }),
});

async function setup(): Promise<{ provider: ScriptedProvider; root: Conversation }> {
  const provider = createScriptedProvider({ contextWindow: 8_000 });
  const economy = createContextEconomy({ dataDir: dir, mode: "lite" });
  const probe = defineExtension({ name: "test-probe", tools: [probeTool] });
  const vcc = createVccCompactionExtension({ log: () => {} });
  const registry = createRegistry();
  for (const extension of [probe, economy.extension, vcc]) registry.install(extension);
  const { harness } = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: {
      models: provider.models,
      registry,
      settings: {
        compaction: {
          enabled: true,
          reserveTokens: 2_000,
          keepRecentTokens: 300,
          backgroundTokens: 0,
        },
      },
    },
    context: ctx,
  });
  open.push(harness);
  const root = await harness.root(ctx, {
    agent: { model: provider.model, extensions: [probe, economy.extension, vcc] },
  });
  return { provider, root };
}

async function ask(root: Conversation, content: string): Promise<void> {
  const settled = await (await root.submit({ type: "input", content }, ctx)).wait(ctx);
  if (settled.status !== "done") throw new Error(`input not answered: ${JSON.stringify(settled)}`);
}

/** The head marker's text, or "" when the context has none. */
async function headText(root: Conversation): Promise<string> {
  const marker = (await root.context(ctx)).head?.model?.[0];
  if (marker?.role !== "user") return "";
  return typeof marker.content === "string"
    ? marker.content
    : marker.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("recall across a pi-vcc compaction", () => {
  it("returns the original tool result for a #N from the summary", async () => {
    const { provider, root } = await setup();
    provider.enqueue(callTools(toolCall("probe", {}, "call-probe")), answer("found it"));
    await ask(root, "where is the build cache?");
    for (const word of ["alpha", "bravo", "charlie", "delta"]) {
      provider.enqueue(answer(`ok ${word}`));
      await ask(root, `${word} `.repeat(1_000));
    }
    const summary = await headText(root);
    expect(summary).toContain("`recall`");
    // The probe's call left the context; only the summary refers to it.
    const view = await root.context(ctx);
    expect(JSON.stringify(view.messages)).not.toContain(PROBE_LINE);

    const refs = [...new Set([...summary.matchAll(/#(\d+)/g)].map((m) => m[1] ?? ""))];
    expect(refs.length).toBeGreaterThan(0);
    const before = provider.requests.length;
    provider.enqueue(
      ...refs.map((ref, i) => callTools(toolCall("recall", { id: `#${ref}` }, `recall-${i}`))),
      answer("recalled"),
    );
    await ask(root, "recall the refs");
    const recalled = provider.requests
      .slice(before + 1)
      .map((request) => toolResultTexts(request).at(-1) ?? "");
    // One of the refs is the probe's call: its recall shows the call and its stored result.
    const probe = recalled.find((text) => text.includes(PROBE_LINE));
    expect(probe).toMatch(/^\[recall #\d+\] pi\.assistant — the message as stored/);
    expect(probe).toContain("→ probe {}");
    expect(probe).toContain("← probe:");
  });

  it("refuses an entry outside the thread and raw on an entry", async () => {
    const { provider, root } = await setup();
    provider.enqueue(
      callTools(toolCall("recall", { id: "#999999" }, "r-1")),
      callTools(toolCall("recall", { id: "#1", raw: true }, "r-2")),
      answer("done"),
    );
    await ask(root, "recall");
    const [missing, raw] = provider.requests
      .slice(1)
      .map((request) => toolResultTexts(request).at(-1) ?? "");
    expect(missing).toBe("no entry #999999 in this thread's history.");
    expect(raw).toMatch(/^#1 is a message; raw works only/);
  });
});
