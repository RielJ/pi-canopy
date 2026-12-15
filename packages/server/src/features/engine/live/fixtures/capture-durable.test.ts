/**
 * Captures `durable-views.json`: what today's Pi Durable views hold after the scripted scenarios
 * the host's test extension also plays (`packages/host/src/features/testing/scripted-extension.ts`).
 * The live-doc golden test compares pi sessions against it. Run once with
 * `PI_CANOPY_CAPTURE_GOLDEN=1 pnpm exec vitest run <this file>`; it is skipped otherwise, and
 * the Durable code it needs is deleted later in the Option-1 rewrite.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  defineTool,
  type Harness,
} from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  answer,
  callTools,
  createScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import {
  GOLDEN_SCENARIO_NAMES,
  GOLDEN_SCENARIOS,
  type GoldenScenario,
  normalizeView,
  type NormalView,
} from "./normalize-view";

const ctx = BACKGROUND_CONTEXT;
const CAPTURE = process.env.PI_CANOPY_CAPTURE_GOLDEN === "1";
const GOLDEN_FILE = join(import.meta.dirname, "durable-views.json");

const REPLIES: Record<GoldenScenario, AssistantMessage[]> = {
  text: [answer("Hello from the script.")],
  tool: [callTools(toolCall("probe", {}, "call_probe")), answer("The probe said PROBE OUTPUT.")],
  error: [fauxAssistantMessage([], { stopReason: "error", errorMessage: "scripted failure" })],
  compaction: [answer("ok"), answer("ok"), answer("ok"), answer("SUMMARY")],
};

const probe = defineExtension({
  name: "golden",
  tools: [
    defineTool({
      name: "probe",
      description: "Return a fixed string.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => ({ output: [{ type: "text", text: "PROBE OUTPUT" }] }),
    }),
  ],
});

/** Plays one scenario on a fresh harness and returns its normalized view. */
async function capture(scenario: GoldenScenario, dir: string): Promise<NormalView> {
  const provider = createScriptedProvider();
  provider.enqueue(...REPLIES[scenario]);
  const registry = createRegistry();
  registry.install(probe);
  let harness: Harness | undefined;
  try {
    ({ harness } = await openSqliteHarness({
      path: join(dir, `${scenario}.sqlite`),
      options: {
        models: provider.models,
        registry,
        settings: {
          retry: { enabled: false },
          compaction: { enabled: false, keepRecentTokens: 150 },
        },
      },
      context: ctx,
    }));
    const root = await harness.root(ctx, { agent: { model: provider.model } });
    for (const content of GOLDEN_SCENARIOS[scenario]) {
      await (await root.submit({ type: "input", content }, ctx)).wait(ctx);
    }
    if (scenario === "compaction") {
      await harness.waitForTask(await root.compact(undefined, ctx), ctx);
    }
    await root.waitForIdle(ctx);
    expect(provider.pending(), `${scenario}: unused scripted replies`).toBe(0);
    const handle = await root.watch(ctx, { min: 100, max: 200 });
    try {
      return normalizeView(handle.value);
    } finally {
      handle.stop();
    }
  } finally {
    await harness?.close(ctx);
  }
}

describe.skipIf(!CAPTURE)("capture Durable golden views", () => {
  it("writes durable-views.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "golden-"));
    try {
      const views: Partial<Record<GoldenScenario, NormalView>> = {};
      for (const scenario of GOLDEN_SCENARIO_NAMES) {
        const view = await capture(scenario, dir);
        expect(view.entries.length).toBeGreaterThan(0);
        views[scenario] = view;
      }
      await writeFile(GOLDEN_FILE, `${JSON.stringify(views, null, 2)}\n`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
