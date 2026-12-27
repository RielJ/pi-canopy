import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AssistantMessage, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it } from "vitest";
import { readSessionFile } from "@/features/protocol/read-session";
import { SCRIPTED_MODEL_REF } from "@/features/testing/scripted-provider";
import { createTestHost, type TestHost } from "@/features/testing/test-host";

const HUGE = { provider: "wide", modelId: "huge" };
const SMALL = { provider: "wide", modelId: "small" };

let h: TestHost | undefined;
afterEach(async () => {
  await h?.dispose();
  h = undefined;
});

/** A host whose extension adds a 1M and a 128k model; each answer reports `inputTokens`. */
async function wideHost(options: { autoCompaction?: boolean; inputTokens?: number } = {}) {
  const requestWindows: number[] = [];
  let api: ExtensionAPI | undefined;
  let context: ExtensionContext | undefined;
  const model = (id: string, contextWindow: number) => ({
    id,
    name: id,
    reasoning: false,
    input: ["text" as const],
    cost: { input: 1, output: 1, cacheRead: 0.1, cacheWrite: 1 },
    contextWindow,
    maxTokens: 64_000,
  });
  const host = await createTestHost({
    autoCompaction: options.autoCompaction ?? false,
    extensionFactories: [
      {
        name: "wide",
        factory: (pi) => {
          api = pi;
          pi.on("session_start", (_event, ctx) => {
            context = ctx;
          });
          pi.registerProvider("wide", {
            baseUrl: "http://127.0.0.1:9",
            apiKey: "wide-key",
            api: "wide-api",
            models: [model("huge", 1_000_000), model("small", 128_000)],
            streamSimple: (requested) => {
              requestWindows.push(requested.contextWindow);
              const input = options.inputTokens ?? 100;
              const message: AssistantMessage = {
                role: "assistant",
                content: [{ type: "text", text: "ok" }],
                api: requested.api,
                provider: requested.provider,
                model: requested.id,
                usage: {
                  input,
                  output: 20,
                  cacheRead: 0,
                  cacheWrite: 0,
                  totalTokens: input + 20,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                },
                stopReason: "stop",
                timestamp: Date.now(),
              };
              const stream = createAssistantMessageEventStream();
              queueMicrotask(() => {
                stream.push({ type: "start", partial: message });
                stream.push({ type: "done", reason: "stop", message });
                stream.end(message);
              });
              return stream;
            },
          });
        },
      },
    ],
  });
  h = host;
  const cwd = host.tempDir("cwd");
  return {
    host,
    requestWindows,
    pi: () => {
      if (!api) throw new Error("the extension did not load");
      return api;
    },
    /** The window the open session works with, as pi reports it. */
    window: () => context?.getContextUsage()?.contextWindow,
    open: (ref?: { provider: string; modelId: string }) =>
      host.registry.open({
        sessionKey: "n1",
        cwd,
        sessionDir: host.tempDir("sessions"),
        role: "node",
        readOnly: false,
        checkTerminalPi: false,
        canopyTools: [],
        ...(ref ? { model: ref } : {}),
      }),
    async prompt(text: string) {
      const settled = () =>
        host.events.filter(
          ({ event }) =>
            typeof event === "object" &&
            event !== null &&
            "type" in event &&
            event.type === "agent_settled",
        ).length;
      const before = settled();
      await host.registry.prompt({ sessionKey: "n1", text });
      await host.waitForEvent(() => settled() > before);
    },
  };
}

it("opens a 1M model from an extension's provider at 200k and sends requests with its own window", async () => {
  const wide = await wideHost();
  await wide.open(HUGE);
  expect(wide.window()).toBe(200_000);

  await wide.prompt("hi");
  expect(wide.requestWindows).toEqual([1_000_000]);
  expect(wide.window()).toBe(200_000);
});

it("caps the model pi picks from the user's settings", async () => {
  const wide = await wideHost();
  mkdirSync(wide.host.agentDir, { recursive: true });
  writeFileSync(
    join(wide.host.agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: HUGE.provider, defaultModel: HUGE.modelId }),
  );
  const opened = await wide.open();
  expect(opened.current?.model).toEqual(HUGE);
  expect(wide.window()).toBe(200_000);
});

it("leaves a 128k model at 128k", async () => {
  const wide = await wideHost();
  await wide.open(SMALL);
  expect(wide.window()).toBe(128_000);
});

it("caps a model change, and lists the capped window", async () => {
  const wide = await wideHost();
  await wide.open(SCRIPTED_MODEL_REF);
  expect(wide.window()).toBe(100_000);

  await wide.host.registry.setModel({ sessionKey: "n1", model: HUGE });
  expect(wide.window()).toBe(200_000);

  const { models } = await wide.host.registry.models({ sessionKey: "n1" });
  const windows = models
    .filter(({ provider }) => provider === "wide")
    .map(({ modelId, contextWindow }) => [modelId, contextWindow]);
  expect(windows).toEqual([
    ["huge", 200_000],
    ["small", 128_000],
  ]);
});

it("caps a model an extension built itself", async () => {
  const wide = await wideHost();
  await wide.open(SMALL);
  const built = {
    id: "huge",
    name: "Built",
    api: "wide-api",
    provider: "wide",
    baseUrl: "http://127.0.0.1:9",
    reasoning: false,
    input: ["text" as const],
    cost: { input: 1, output: 1, cacheRead: 0.1, cacheWrite: 1 },
    contextWindow: 1_000_000,
    maxTokens: 64_000,
  };
  expect(await wide.pi().setModel(built)).toBe(true);
  expect(wide.window()).toBe(200_000);
  expect(built.contextWindow).toBe(1_000_000);
});

it("caps the models listed for a folder", async () => {
  const wide = await wideHost();
  const { models } = await wide.host.registry.modelsForFolder({
    cwd: wide.host.tempDir("folder"),
    deny: [],
  });
  expect(models.find(({ modelId }) => modelId === "huge")?.contextWindow).toBe(200_000);
});

it("compacts a 1M model's session once it nears 200k", { timeout: 20_000 }, async () => {
  const wide = await wideHost({ autoCompaction: true, inputTokens: 190_000 });
  const opened = await wide.open(HUGE);
  // pi keeps the last 20,000 tokens as they are, so only what came before this is summarized.
  await wide.prompt("word ".repeat(20_000));
  await wide.prompt("word ".repeat(20_000));

  const { entries } = await readSessionFile(opened.file);
  expect(entries.some(({ entry }) => entry.type === "compaction")).toBe(true);
});
